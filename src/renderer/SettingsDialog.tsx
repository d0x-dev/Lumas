import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  Activity, ArrowLeft, ArrowRight, BookOpen, Check, ChevronRight, CircleUserRound, Cpu, Folder,
  FolderOpen, Gauge, History, Info, KeyRound, Keyboard, LoaderCircle, CircleAlert, Palette, Pencil,
  Plus, RefreshCw, Search, Settings, Shield, ShieldCheck, SlidersHorizontal,
  Trash2, UserRound, Workflow, Wrench, X, type LucideIcon,
} from 'lucide-react'
import type { AppSettings, AppUpdateState, ChatMode, IntelligenceLevel, ModelOption, ProviderRecord } from '@shared/contracts'
import {
  AboutDiagnosticsPanel,
  KeyboardShortcutsPanel,
  ProfilePanel,
  UpdatesPanel,
  UsageStatsPanel,
} from './SettingsPanels'
import './settings-dialog.css'

export interface SettingsDialogProps {
  settings: AppSettings
  providers: ProviderRecord[]
  models?: ModelOption[]
  activeRunsCount?: number
  updateState?: AppUpdateState | null
  onSave: (patch: Partial<AppSettings>) => Promise<void>
  onClose: () => void
  onProviders: () => void
  onManageSkills?: () => void
  onOpenActivity?: () => void
  onBridge: () => void
  onWorkspace: () => Promise<void>
  onClearWorkspace?: () => Promise<void>
  onRecentWorkspace?: (path: string) => Promise<void>
  onClearChats: () => Promise<void>
  initialSection?: string
}

type SectionId = 'general' | 'profile' | 'account' | 'tools' | 'privacy' | 'appearance' | 'models' | 'skills' |
  'permissions' | 'context' | 'intelligence' | 'personalization' | 'security' | 'safety' | 'audit' | 'workspace' |
  'usage' | 'updates' | 'shortcuts' | 'about'
type Section = { id: SectionId; name: string; group: string; icon: LucideIcon; description: string; topics: string[] }

const sections: Section[] = [
  { id: 'general', name: 'General', group: 'Core', icon: Settings, description: 'Basic application behavior.', topics: ['Send on Enter', 'Send queued messages', 'Stream Responses', 'Notifications', 'Confirm Destructive Actions'] },
  { id: 'profile', name: 'Profile', group: 'Core', icon: UserRound, description: 'Local identity, handle, and 12-week token activity.', topics: ['Display name', 'Edit profile', 'Token activity'] },
  { id: 'account', name: 'Local Account', group: 'Core', icon: CircleUserRound, description: 'The profile and connections on this device.', topics: ['Local profile', 'Provider connections'] },
  { id: 'tools', name: 'Tools', group: 'Core', icon: Wrench, description: 'Developer and browser networking tools.', topics: ['Browser Networking tools', 'Live capture', 'Auto-save'] },
  { id: 'privacy', name: 'Data & Privacy', group: 'Core', icon: Shield, description: 'Manage the conversations saved on this device.', topics: ['Conversation storage', 'Clear chat history'] },
  { id: 'appearance', name: 'Appearance', group: 'Core', icon: Palette, description: 'Adjust the theme, text size, and spacing.', topics: ['Color theme', 'Text size', 'Compact mode'] },
  { id: 'models', name: 'Models & Providers', group: 'AI & Models', icon: Cpu, description: 'Choose the model for new conversations.', topics: ['Default provider', 'Default model', 'Manage providers', 'Antigravity bridge'] },
  { id: 'skills', name: 'Skills', group: 'AI & Models', icon: Cpu, description: 'Manage reusable instructions and available tools.', topics: ['Instruction skills', 'Workspace files', 'Git', 'Terminal', 'System diagnostics', 'Browser control'] },
  { id: 'permissions', name: 'Agent Permissions', group: 'AI & Models', icon: Shield, description: 'Choose a starting access level for new conversations.', topics: ['Default access', 'Sensitive actions'] },
  { id: 'context', name: 'Context & Memory', group: 'AI & Models', icon: BookOpen, description: 'Control the conversation history sent with each request.', topics: ['Remember conversation context'] },
  { id: 'intelligence', name: 'Intelligence', group: 'AI & Models', icon: Gauge, description: 'Set the planning depth for new conversations.', topics: ['Default intelligence'] },
  { id: 'personalization', name: 'Personalization', group: 'AI & Models', icon: SlidersHorizontal, description: 'Customize agent instructions and reusable workflow prompts.', topics: ['Global agent instructions', 'Workflows'] },
  { id: 'security', name: 'Security Center', group: 'Security', icon: KeyRound, description: 'Review how provider credentials are stored.', topics: ['Credential storage', 'Saved credentials'] },
  { id: 'safety', name: 'Safety Center', group: 'Security', icon: ShieldCheck, description: 'Review the approval settings for this device.', topics: ['Agent approvals', 'Conversation deletion'] },
  { id: 'audit', name: 'Hooks & Audit', group: 'Security', icon: History, description: 'Review agent actions recorded on this device.', topics: ['Activity log'] },
  { id: 'workspace', name: 'Workspace', group: 'Workspace', icon: Folder, description: 'Select the project folder available to the agent, or use No project.', topics: ['Current workspace', 'Recent workspaces'] },
  { id: 'usage', name: 'Usage & Stats', group: 'System', icon: Activity, description: 'Token consumption, request counts, latency, and per-model records.', topics: ['Rolling 24h', 'Total tokens', 'Recent usage records'] },
  { id: 'updates', name: 'Updates', group: 'System', icon: RefreshCw, description: 'Check GitHub Releases automatically, download installers, and update.', topics: ['Automatic updates', 'Check for updates', 'Download setup', 'Restart & install'] },
  { id: 'shortcuts', name: 'Keyboard Shortcuts', group: 'System', icon: Keyboard, description: 'Quick keyboard access to common actions.', topics: ['New Session', 'Command Palette', 'Settings', 'Toggle Theme'] },
  { id: 'about', name: 'About & Diagnostics', group: 'System', icon: Info, description: 'Version, runtime, storage paths, and local latency diagnostics.', topics: ['Version', 'Connectivity', 'Local diagnostics'] },
]

const skillChoices = [
  { id: 'workspace', title: 'Workspace files', description: 'Read, search, and edit files in the selected workspace.' },
  { id: 'git', title: 'Git', description: 'Inspect changes and manage branches and commits.' },
  { id: 'terminal', title: 'Terminal', description: 'Run commands with PowerShell or Command Prompt.' },
  { id: 'diagnostics', title: 'System diagnostics', description: 'Read local system and development environment information.' },
  { id: 'browser', title: 'Browser control', description: 'Navigate, inspect DOM, run custom page actions, and capture screenshots in the built-in browser.' },
]

const intelligenceDetails: Record<IntelligenceLevel, string> = {
  low: 'Quick responses with minimal planning.',
  medium: 'Inspect relevant files, plan the work, and verify the result.',
  high: 'Plan multi-file changes and run relevant checks.',
  ultra: 'Explore complex codebases and verify changes in multiple stages.',
}

const accessDetails: Record<ChatMode, { label: string; description: string }> = {
  chat: { label: 'Chat only', description: 'Talk to a model without giving it access to tools.' },
  agent: { label: 'Agent', description: 'Review requests to change files or run commands.' },
  autonomous: { label: 'Autonomous', description: 'Let the agent carry out routine project actions.' },
  full_access: { label: 'Full access', description: 'Run every command, file edit, and tool automatically with no restrictions.' },
}

function Row({ title, description, children, stacked = false }: {
  title: string; description?: ReactNode; children?: ReactNode; stacked?: boolean
}) {
  return <div className={`sd-row${stacked ? ' sd-stacked' : ''}`} data-setting={title}>
    <div className="sd-row-copy"><h4>{title}</h4>{description && <p>{description}</p>}</div>
    {children}
  </div>
}

function Toggle({ title, description, value, onChange }: {
  title: string; description: string; value: boolean; onChange: (value: boolean) => void
}) {
  const id = useId()
  return <div className="sd-row" data-setting={title}>
    <div className="sd-row-copy"><h4><label htmlFor={id}>{title}</label></h4><p id={id + '-help'}>{description}</p></div>
    <button type="button" id={id} role="switch" aria-checked={value} aria-label={title} aria-describedby={id + '-help'}
      className="sd-toggle" onClick={() => onChange(!value)}><span /></button>
  </div>
}

type RunAction = (operation: () => Promise<void>, success?: string) => Promise<boolean>
type WorkflowEntry = { id: string; name: string; prompt: string }

function TextPreference({ label, value, placeholder, multiline = false, maxLength, run, onSave }: {
  label: string; value: string; placeholder: string; multiline?: boolean; maxLength: number; run: RunAction; onSave: (value: string) => Promise<void>
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const fieldProps = { 'aria-label': label, value: draft, placeholder, maxLength, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value) }
  return <form className="sd-form" onSubmit={event => {
    event.preventDefault()
    if (draft.trim() !== value) void run(() => onSave(draft.trim()), 'Changes saved.')
  }}>
    {multiline ? <textarea className="sd-field" rows={4} {...fieldProps} /> : <input className="sd-field" {...fieldProps} />}
    <button type="submit" className="sd-button" disabled={draft.trim() === value}>Save changes</button>
  </form>
}

function WorkflowEditor({ workflows, run, onSave }: {
  workflows: WorkflowEntry[]; run: RunAction; onSave: (value: WorkflowEntry[]) => Promise<void>
}) {
  const [draft, setDraft] = useState<WorkflowEntry | null>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const editing = draft?.id
  useEffect(() => { if (editing !== undefined) nameInput.current?.focus() }, [editing])
  async function save() {
    if (!draft) return
    const entry = { id: draft.id || crypto.randomUUID(), name: draft.name.trim(), prompt: draft.prompt.trim() }
    if (!entry.name || !entry.prompt) return
    const next = draft.id ? workflows.map(item => item.id === draft.id ? entry : item) : [...workflows, entry]
    if (await run(() => onSave(next), 'Workflow saved.')) setDraft(null)
  }
  return <div className="sd-workflows">
    {workflows.map(item => <div className="sd-workflow" key={item.id}>
      <Workflow size={16} /><span>{item.name}</span>
      <button type="button" className="sd-icon" title={`Edit ${item.name}`} aria-label={`Edit ${item.name}`} onClick={() => setDraft(item)}><Pencil size={15} /></button>
      <button type="button" className="sd-icon" title={`Remove ${item.name}`} aria-label={`Remove ${item.name}`} onClick={() => {
        void run(() => onSave(workflows.filter(other => other.id !== item.id)), 'Workflow removed.').then(ok => {
          if (ok && draft?.id === item.id) setDraft(null)
        })
      }}><Trash2 size={15} /></button>
    </div>)}
    {draft ? <form className="sd-form" onSubmit={event => { event.preventDefault(); void save() }}>
      <label>Workflow name<input className="sd-field" ref={nameInput} value={draft.name} required maxLength={120} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>Prompt<textarea className="sd-field" value={draft.prompt} required maxLength={16000} rows={3} onChange={event => setDraft({ ...draft, prompt: event.target.value })} /></label>
      <div className="sd-actions"><button className="sd-button" disabled={!draft.name.trim() || !draft.prompt.trim()} type="submit">Save workflow</button>
        <button type="button" className="sd-button" onClick={() => setDraft(null)}>Cancel</button></div>
    </form> : <button type="button" className="sd-button" disabled={workflows.length >= 32} title={workflows.length >= 32 ? 'All 32 workflow slots are in use.' : undefined} onClick={() => setDraft({ id: '', name: '', prompt: '' })}><Plus size={15} />New workflow</button>}
  </div>
}

function AuditLog() {
  const [entries, setEntries] = useState<Awaited<ReturnType<typeof window.lumas.getAuditLog>>>([])
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    window.lumas.getAuditLog().then(records => { if (active) setEntries(records) })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Could not read the activity log.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [revision])
  return <>
    <Row title="Activity log" description={loading ? 'Loading activity...' : `${entries.length} recent ${entries.length === 1 ? 'action' : 'actions'}`}>
      <button type="button" className="sd-button" disabled={loading} onClick={() => setRevision(n => n + 1)}><RefreshCw size={14} />Refresh</button>
    </Row>
    {error ? <p role="alert" className="sd-error-line">{error}</p> : !loading && !entries.length ? <p className="sd-note">Agent actions will appear here once recorded.</p> :
      <ul className="sd-audit">{entries.map(entry => <li key={entry.id}>
        <div><strong>{entry.actionType.replace(/_/g, ' ')}</strong><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time></div>
        <code>{entry.commandOrTarget}</code>
        <small>{entry.approved ? 'Allowed' : 'Declined'}{entry.sensitive ? ' · Sensitive action' : ''}{entry.exitCode != null ? ` · Exit code ${entry.exitCode}` : ''}</small>
      </li>)}</ul>}
  </>
}

function sectionFromName(name?: string) {
  const key = name?.trim().toLowerCase()
  return sections.find(section => section.id === key || section.name.toLowerCase() === key)?.id || 'general'
}

function moveListFocus(event: KeyboardEvent<HTMLElement>) {
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
  if (index < 0 || !buttons.length) return
  event.preventDefault()
  const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
    (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
  buttons[nextIndex].focus()
}

export function SettingsDialog({ settings, providers, models = [], activeRunsCount = 0, updateState = null, onSave, onClose, onProviders,
  onBridge, onManageSkills, onOpenActivity, onWorkspace, onClearWorkspace, onRecentWorkspace, onClearChats, initialSection }: SettingsDialogProps) {
  const [currentId, setCurrentId] = useState<SectionId>(() => sectionFromName(initialSection))
  const [query, setQuery] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)
  const pending = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const surface = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const searchResults = useRef<HTMLDivElement>(null)
  const focusSetting = useRef<string | null>(null)
  const actionFocus = useRef<HTMLElement | null>(null)
  const titleId = useId()
  const sectionTitleId = useId()
  const current = sections.find(section => section.id === currentId)!
  const searchTerm = query.trim().toLowerCase()
  const results = searchTerm ? sections.flatMap(section => {
    const sectionMatch = section.name.toLowerCase().includes(searchTerm)
    const topics = section.topics.filter(topic => topic.toLowerCase().includes(searchTerm))
    if (!sectionMatch && !topics.length && !section.description.toLowerCase().includes(searchTerm)) return []
    return [{ section, topics }]
  }) : []

  useEffect(() => {
    const node = dialog.current
    if (!node) return
    const priorFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    node.showModal()
    node.focus({ preventScroll: true })
    return () => {
      node.close()
      if (priorFocus?.isConnected) priorFocus.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const page = surface.current
    if (!page) return
    page.scrollTop = 0
    if (!searchTerm && focusSetting.current) {
      const target = Array.from(page.querySelectorAll<HTMLElement>('[data-setting]')).find(row => row.dataset.setting === focusSetting.current)
      const control = target?.querySelector<HTMLElement>('button:not(:disabled), input, select, textarea')
      if (control) control.focus()
      else if (target) { target.tabIndex = -1; target.focus() }
      else page.querySelector<HTMLElement>('h3')?.focus()
      focusSetting.current = null
    }
  }, [currentId, searchTerm])

  useLayoutEffect(() => {
    if (busy || !actionFocus.current) return
    const previous = actionFocus.current
    actionFocus.current = null
    if (document.activeElement === document.body || document.activeElement === dialog.current) {
      if (previous.isConnected && !previous.matches(':disabled')) previous.focus({ preventScroll: true })
      else dialog.current?.focus({ preventScroll: true })
    }
  }, [busy])

  function navigate(section: SectionId, topic?: string) {
    focusSetting.current = topic || null
    setCurrentId(section)
    setQuery('')
    setNotice(null)
    setConfirmClear(false)
  }

  const run: RunAction = async (operation, success) => {
    if (pending.current) return false
    pending.current = true
    actionFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setNotice(null)
    setBusy(true)
    try {
      await operation()
      if (success) setNotice({ text: success })
      return true
    } catch (reason) {
      setNotice({ text: reason instanceof Error ? reason.message : 'Could not complete the change.', error: true })
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  function save(patch: Partial<AppSettings>) { void run(() => onSave(patch), 'Changes saved.') }
  async function clearChats() { if (await run(onClearChats, 'Chat history cleared.')) setConfirmClear(false) }
  const enabledProviders = providers.filter(provider => provider.enabled)
  const selectedProvider = enabledProviders.find(provider => provider.id === settings.defaultProviderId) ?? enabledProviders[0]
  const providerModels = selectedProvider ? models.filter(model => model.providerId === selectedProvider.id) : []
  const savedModelId = selectedProvider?.id === settings.defaultProviderId ? settings.defaultModelId : undefined
  const selectedModelId = savedModelId || selectedProvider?.modelId || providerModels[0]?.id || ''
  const modelOptions = new Map(providerModels.map(model => [model.id, model.name || model.id]))
  if (selectedProvider?.modelId && !modelOptions.has(selectedProvider.modelId)) modelOptions.set(selectedProvider.modelId, selectedProvider.modelId)
  if (savedModelId && !modelOptions.has(savedModelId)) modelOptions.set(savedModelId, savedModelId)
  const skills = settings.enabledSkills ?? skillChoices.map(skill => skill.id)
  const access = settings.defaultMode ?? 'chat'
  const confirmDestructive = settings.confirmDestructiveActions ?? true

  function renderSection() {
    switch (currentId) {
      case 'general': return <>
        <Toggle title="Send on Enter" description="Press Enter to send messages. Shift+Enter for a new line." value={settings.sendOnEnter ?? true} onChange={sendOnEnter => save({ sendOnEnter })} />
        <Row title="Send queued messages" description="Choose whether messages sent while the agent is busy wait in the queue or interrupt and send immediately.">
          <select
            className="sd-select"
            aria-label="Send queued messages"
            value={settings.queueMode ?? 'after_completion'}
            onChange={event => save({ queueMode: event.target.value as AppSettings['queueMode'] })}
          >
            <option value="after_completion">After last completion</option>
            <option value="instantly">Instantly</option>
          </select>
        </Row>
        <Toggle title="Stream Responses" description="Show AI output and reasoning as it is generated." value={settings.streamResponses ?? true} onChange={streamResponses => save({ streamResponses })} />
        <Toggle title="Notifications" description="Show desktop notifications when a task finishes." value={settings.notifications ?? true} onChange={notifications => save({ notifications })} />
        <Toggle title="Confirm Destructive Actions" description="Ask before deleting conversations or clearing chat history." value={confirmDestructive} onChange={confirmDestructiveActions => save({ confirmDestructiveActions })} />
      </>
      case 'profile': return <ProfilePanel settings={settings} onSaveProfile={patch => onSave(patch)} />
      case 'account': return <>
        <Row title="Local profile" description={settings.profileName || 'Local user'}><button type="button" className="sd-button" onClick={() => navigate('profile')}><UserRound size={14} />Edit profile</button></Row>
        <Row title="Provider connections" description={`${enabledProviders.length} enabled on this device.`}><button type="button" className="sd-button" onClick={onProviders}>Manage providers<ChevronRight size={14} /></button></Row>
      </>
      case 'privacy': return <>
        <Row title="Conversation storage" description="Chat history is saved in a local database. Messages you send are processed by the provider you select." />
        <Row title="Clear chat history" description="Permanently delete all saved conversations and their messages.">
          {confirmClear ? <div className="sd-actions"><button type="button" className="sd-button" onClick={() => setConfirmClear(false)}>Cancel</button>
            <button type="button" className="sd-button sd-danger" onClick={() => void clearChats()}>Confirm deletion</button></div> :
            <button type="button" className="sd-button sd-danger" onClick={() => { if (confirmDestructive) setConfirmClear(true); else void clearChats() }}><Trash2 size={14} />Clear history</button>}
        </Row>
      </>
      case 'appearance': return <>
        <Row title="Color theme" description="Choose the color scheme for Lumas."><select className="sd-select" aria-label="Color theme" value={settings.theme} onChange={event => save({ theme: event.target.value as AppSettings['theme'] })}>
          <option value="dark">Dark</option><option value="light">Light</option><option value="system">Use system setting</option></select></Row>
        <Row title="Text size" description="Set the reading size for conversations."><select className="sd-select" aria-label="Text size" value={settings.fontSize ?? 'normal'} onChange={event => save({ fontSize: event.target.value as AppSettings['fontSize'] })}>
          <option value="small">Small</option><option value="normal">Normal</option><option value="large">Large</option></select></Row>
        <Toggle title="Compact mode" description="Use tighter spacing in the chat workspace." value={settings.compactMode ?? false} onChange={compactMode => save({ compactMode })} />
      </>
      case 'models': return <>
        <Row title="Default provider" description="Used when you start a conversation."><select className="sd-select" aria-label="Default provider" disabled={!enabledProviders.length} value={selectedProvider?.id || ''} onChange={event => {
          const provider = enabledProviders.find(item => item.id === event.target.value)
          if (provider) save({ defaultProviderId: provider.id, defaultModelId: provider.modelId || models.find(model => model.providerId === provider.id)?.id || '' })
        }}>{!enabledProviders.length && <option value="">No enabled providers</option>}{enabledProviders.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}</select></Row>
        <Row title="Default model" description="Models come from the selected provider's catalog."><select className="sd-select" aria-label="Default model" disabled={!modelOptions.size} value={selectedModelId} onChange={event => {
          if (selectedProvider) save({ defaultProviderId: selectedProvider.id, defaultModelId: event.target.value })
        }}>
          {!modelOptions.size && <option value="">No models available</option>}{Array.from(modelOptions, ([id, name]) => <option key={id} value={id}>{name}</option>)}</select></Row>
        <Row title="Manage providers" description="Add a connection, discover models, or test a provider."><button type="button" className="sd-button" onClick={onProviders}>Open providers<ArrowRight size={14} /></button></Row>
        <Row title="Antigravity bridge" description={settings.bridgeUrl}><button type="button" className="sd-button" onClick={onBridge}>Open bridge<ArrowRight size={14} /></button></Row>
      </>
      case 'skills': return <>
        {onManageSkills && <Row title="Instruction skills" description="Choose reusable instructions to include with your messages.">
          <button type="button" className="sd-button" onClick={onManageSkills}>Open skills<ArrowRight size={14}/></button>
        </Row>}
        {skillChoices.map(skill => <Toggle key={skill.id} title={skill.title} description={skill.description} value={skills.includes(skill.id)}
          onChange={enabled => save({ enabledSkills: enabled ? [...skills, skill.id] : skills.filter(id => id !== skill.id) })} />)}
      </>
      case 'permissions': return <>
        <Row title="Default access" description={accessDetails[access].description}><select aria-label="Default access" className="sd-select" value={access} onChange={event => save({ defaultMode: event.target.value as ChatMode })}>
          {Object.entries(accessDetails).map(([id, item]) => <option value={id} key={id}>{item.label}</option>)}</select></Row>
        <Row title="Sensitive actions" description={access === 'full_access' ? 'Full access skips all confirmation prompts and path restrictions.' : 'Destructive or privileged agent actions require your approval.'} />
      </>
      case 'context': return <Toggle title="Remember conversation context" description="Include recent messages and let the assistant look up earlier text from this chat, including messages above the visible history." value={settings.rememberContext ?? true} onChange={rememberContext => save({ rememberContext })} />
      case 'intelligence': return <Row title="Default intelligence" description={intelligenceDetails[settings.defaultIntelligence]}><select className="sd-select" aria-label="Default intelligence" value={settings.defaultIntelligence} onChange={event => save({ defaultIntelligence: event.target.value as IntelligenceLevel })}>
        {Object.keys(intelligenceDetails).map(level => <option key={level} value={level}>{level[0].toUpperCase() + level.slice(1)}</option>)}</select></Row>
      case 'personalization': return <>
        <Row title="Global agent instructions" description="Give the agent standing instructions for project work." stacked>
          <TextPreference label="Global agent instructions" value={settings.globalInstructions} maxLength={32000} placeholder="Add instructions for the agent..." multiline run={run} onSave={globalInstructions => onSave({ globalInstructions })} />
        </Row>
        <Row title="Workflows" description="Save prompts to reuse from the workspace." stacked>
          <WorkflowEditor workflows={settings.workflows ?? []} run={run} onSave={workflows => onSave({ workflows })} />
        </Row>
      </>
      case 'security': return <>
        <Row title="Credential storage" description="Windows protects stored provider API keys and custom headers using DPAPI." />
        <Row title="Saved credentials" description={`${providers.filter(provider => provider.hasApiKey || provider.hasCustomHeaders).length} of ${providers.length} providers have a saved key or custom headers.`}>
          <button type="button" className="sd-button" onClick={onProviders}>Manage credentials<ChevronRight size={14} /></button></Row>
      </>
      case 'safety': return <>
        <Row title="Agent approvals" description={`New conversations start in ${accessDetails[access].label} mode. ${access === 'full_access' ? 'All commands and tools run automatically without restrictions.' : 'Sensitive actions require approval.'}`}><button type="button" className="sd-button" onClick={() => navigate('permissions')}>Agent permissions<ChevronRight size={14} /></button></Row>
        <Toggle title="Conversation deletion" description="Ask for confirmation before removing saved conversations." value={confirmDestructive} onChange={confirmDestructiveActions => save({ confirmDestructiveActions })} />
      </>
      case 'audit': return <AuditLog />
      case 'workspace': return <>
        <Row title="Current workspace" description={settings.workspacePath || 'No project selected (chats save to Recents).'}>
          <div className="sd-actions">
            {settings.workspacePath && onClearWorkspace && (
              <button type="button" className="sd-button" onClick={() => void run(onClearWorkspace, 'Switched to No project.')}>
                No project
              </button>
            )}
            <button type="button" className="sd-button" onClick={() => void run(onWorkspace)}><FolderOpen size={15} />Choose folder</button>
          </div>
        </Row>
        <Row title="Recent workspaces" description={settings.recentWorkspaces?.length ? undefined : 'Folders you open will appear here.'} stacked>
          {Boolean(settings.recentWorkspaces?.length) && <div className="sd-workspaces">{settings.recentWorkspaces?.map(path => <button type="button" className="sd-workspace" key={path} disabled={path === settings.workspacePath} title={path} onClick={() => {
            void run(async () => {
              if (onRecentWorkspace) await onRecentWorkspace(path)
              else { await window.lumas.switchRecentWorkspace(path); await onSave({}) }
            }, 'Workspace changed.')
          }}><Folder size={16} /><span>{path}</span>{path === settings.workspacePath ? <Check size={15} /> : <ChevronRight size={15} />}</button>)}</div>}
        </Row>
      </>
      case 'usage': return <UsageStatsPanel activeRunsCount={activeRunsCount} />
      case 'updates':
        return (
          <UpdatesPanel
            settings={settings}
            updateState={updateState}
            onToggleAuto={async (enabled) => {
              await run(async () => {
                await onSave({ autoCheckUpdates: enabled })
                if (enabled) await window.lumas.checkForUpdates?.(false)
              }, enabled ? 'Automatic updates enabled.' : 'Automatic updates paused.')
            }}
            onCheck={async () => {
              await window.lumas.checkForUpdates?.(true)
            }}
            onDownload={async () => {
              await window.lumas.downloadUpdate?.()
            }}
            onInstall={() => {
              void window.lumas.installDownloadedUpdate?.()
            }}
          />
        )
      case 'shortcuts': return <KeyboardShortcutsPanel />
      case 'about': return <AboutDiagnosticsPanel onOpenActivity={onOpenActivity ? () => { onClose(); onOpenActivity() } : undefined} />
      case 'tools':
        return (
          <>
            <Toggle
              title="Browser Networking tools"
              description="Automatically capture all HTTP and HTTPS browser requests and responses and save them to a file (.lumas/browser_network_capture.json) for developer inspection and AI analysis. Automatically opens the DevTools Network Inspector when active."
              value={Boolean(settings.browserNetworkTools)}
              onChange={(enabled) => {
                void run(async () => {
                  await onSave({ browserNetworkTools: enabled })
                }, enabled ? 'Browser Networking tools enabled.' : 'Browser Networking tools disabled.')
              }}
            />
            <Row title="Capture status" description="Network inspection and live traffic recording status.">
              <span className="sd-pill" style={{ color: settings.browserNetworkTools ? '#4ade80' : 'var(--sd-muted)', borderColor: settings.browserNetworkTools ? 'rgba(74, 222, 128, 0.4)' : undefined }}>
                {settings.browserNetworkTools ? '● Active (Auto-recording browser traffic)' : '○ Inactive (Default)'}
              </span>
            </Row>
            <Row title="Auto-save destination" description="Captured browser traffic is automatically saved to this file in JSON and HAR formats.">
              <code style={{ fontSize: '11.5px', padding: '6px 10px', background: 'var(--sd-control)', borderRadius: '6px', border: '1px solid var(--sd-edge)', wordBreak: 'break-all' }}>
                {settings.workspacePath ? `${settings.workspacePath}\\.lumas\\browser_network_capture.json` : 'AppData\\Local\\Lumas\\network-captures\\browser_network_capture.json'}
              </code>
            </Row>
          </>
        )
    }
  }

  function onKey(event: KeyboardEvent<HTMLDialogElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      search.current?.focus()
      search.current?.select()
    }
    if (event.key === 'Tab' && dialog.current) {
      const elements = Array.from(dialog.current.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, textarea:enabled, [tabindex="0"]'))
        .filter(element => element.offsetParent !== null && !element.closest('fieldset:disabled'))
      const first = elements[0]
      const last = elements[elements.length - 1]
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
        event.preventDefault(); last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first?.focus()
      }
    }
  }

  return <dialog ref={dialog} className="sd-dialog" data-theme={settings.theme} tabIndex={-1} aria-labelledby={titleId} onKeyDown={onKey}
    onCancel={event => { event.preventDefault(); if (query) { setQuery(''); search.current?.focus() } else onClose() }}
    onClick={event => {
      if (event.target !== event.currentTarget) return
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose()
    }}>
    <header className="sd-header">
      <button type="button" className="sd-icon" onClick={onClose} aria-label="Back to workspace" title="Back to workspace"><ArrowLeft size={18} /></button>
      <h2 id={titleId}>Settings</h2>
      <div className="sd-search"><Search size={16} aria-hidden="true" /><input ref={search} type="text" aria-label="Search settings" placeholder="Search settings..." value={query} onChange={event => { setQuery(event.target.value); setNotice(null) }}
        onKeyDown={event => { if (searchTerm && (event.key === 'ArrowDown' || event.key === 'Enter')) { event.preventDefault(); searchResults.current?.querySelector('button')?.focus() } }} />
        {query && <button type="button" className="sd-icon" aria-label="Clear settings search" title="Clear search" onClick={() => { setQuery(''); search.current?.focus() }}><X size={13} /></button>}</div>
    </header>
    <div className="sd-body">
      <nav className="sd-nav" aria-label="Settings categories" onKeyDown={moveListFocus}>
        {['Core', 'AI & Models', 'Security', 'Workspace', 'System'].map(group => <div className="sd-nav-group" key={group}><h3>{group}</h3>
          {sections.filter(section => section.group === group).map(section => <button type="button" className="sd-nav-item" data-selected={!searchTerm && currentId === section.id}
            aria-current={!searchTerm && currentId === section.id ? 'page' : undefined} title={section.name} key={section.id} onClick={() => navigate(section.id)}>
            <section.icon size={17} strokeWidth={1.65} /><span>{section.name}</span></button>)}
        </div>)}
      </nav>
      <section ref={surface} className="sd-content" aria-labelledby={sectionTitleId}>
        {searchTerm ? <>
          <div className="sd-heading"><h3 id={sectionTitleId}>Search results</h3><p role="status">{results.length ? `${results.length} matching ${results.length === 1 ? 'section' : 'sections'}` : `No settings match "${query.trim()}".`}</p></div>
          <div className="sd-results" ref={searchResults} onKeyDown={moveListFocus}>{results.map(({ section, topics }) => <div className="sd-match" key={section.id}>
            <button type="button" onClick={() => navigate(section.id, section.name)}><section.icon size={16} /><strong>{section.name}</strong><ChevronRight size={15} /></button>
            {topics.map(topic => <button className="sd-topic" type="button" key={topic} onClick={() => navigate(section.id, topic)}>{topic}<ChevronRight size={13} /></button>)}
          </div>)}</div>
        </> : <>
          <div className="sd-heading"><h3 id={sectionTitleId} tabIndex={-1}>{current.name}</h3><p>{current.description}</p></div>
          <fieldset className="sd-options" disabled={busy} aria-label={current.name} aria-busy={busy}>{renderSection()}</fieldset>
        </>}
      </section>
    </div>
    <footer className="sd-footer"><div className={`sd-status${notice?.error ? ' sd-status-error' : ''}`} role={notice?.error ? 'alert' : 'status'} aria-live="polite">
      {busy ? <LoaderCircle className="sd-spinner" size={15} /> : notice?.error ? <CircleAlert size={15} /> : <ShieldCheck size={15} />}
      <span>{busy ? 'Working...' : notice?.text || 'Settings are stored on this device.'}</span></div>
      <button type="button" className="sd-button sd-close" onClick={onClose}>Close</button>
    </footer>
  </dialog>
}

export default SettingsDialog
