import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent } from 'react'
import {
  AudioWaveform, Box, Brain, Check, ChevronDown, ChevronLeft, ChevronRight, Eye,
  Folder, FolderPlus, Grid2X2, Layers3, MessageCircle, RotateCcw, Search, Settings2, Shield, ShieldAlert, ShieldCheck,
  SquareCheck, Star, Wrench,
} from 'lucide-react'
import type { ChatMode, IntelligenceLevel, ModelOption, ProviderRecord } from '@shared/contracts'
import { folderName } from './WorkspaceRail'
import './composer-pickers.css'

const levels: IntelligenceLevel[] = ['low', 'medium', 'high', 'ultra']
const levelNames: Record<IntelligenceLevel, string> = { low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' }
const amounts = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

const capabilities = [
  {
    id: 'vision',
    name: 'Vision',
    icon: Eye,
    alwaysShow: true,
    matches: (m: ModelOption) =>
      m.capabilities.input?.length
        ? m.capabilities.input.some(input => ['image', 'images', 'vision'].includes(input.toLowerCase()))
        : /\b(vl|vision|4o|gemini|claude-3|claude-4|sonnet|opus|haiku|pixtral|llava|minicpm-v|qwen.*vl|llama-3\.2.*vision|nemotron.*vl|gemma-3|gpt-4\.1|gpt-5)\b/i.test(`${m.id} ${m.name || ''}`),
  },
  {
    id: 'reasoning',
    name: 'Thinking',
    icon: Brain,
    alwaysShow: true,
    matches: (m: ModelOption) =>
      m.capabilities.reasoning !== undefined
        ? Boolean(m.capabilities.reasoning)
        : /\b(thinking|reason|r1|o1|o3|o4|qwq|deepseek-r|nemotron.*super|claude.*3\.7|claude.*4|sonnet-4|opus-4|gpt-5|kimi-k2)\b|[-_]thinking/i.test(`${m.id} ${m.name || ''}`),
  },
  {
    id: 'tools',
    name: 'Tools',
    icon: Wrench,
    alwaysShow: true,
    matches: (m: ModelOption) =>
      m.capabilities.tools !== undefined
        ? Boolean(m.capabilities.tools)
        : /\b(gpt-4|gpt-5|claude|gemini|deepseek|qwen|llama-3\.1|llama-3\.3|llama-4|mistral|nemotron|command-r|grok)\b/i.test(`${m.id} ${m.name || ''}`),
  },
  {
    id: 'streaming',
    name: 'Streaming',
    icon: AudioWaveform,
    alwaysShow: false,
    matches: (m: ModelOption) => Boolean(m.capabilities.streaming),
  },
] as const
type ModelFilter = 'all' | 'favorites' | typeof capabilities[number]['id']

const accessOptions = [
  { mode: 'chat', name: 'Chat', icon: MessageCircle, description: 'Discuss and plan without running tools.' },
  { mode: 'agent', name: 'Ask for approval', icon: SquareCheck, description: 'Read workspace files. Ask before file changes and shell commands.' },
  { mode: 'autonomous', name: 'Approve safe actions', icon: ShieldCheck, description: 'Run routine actions automatically. Sensitive actions require approval.' },
  { mode: 'full_access', name: 'Full access', icon: ShieldAlert, description: 'Run every command, file edit, and tool automatically with no approvals or restrictions.' },
] as const

function modelKey(providerId: string, modelId: string) {
  return JSON.stringify([providerId, modelId])
}

function usePicker(width: number, align: 'left' | 'right') {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<CSSProperties>({})
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()

  function close(restoreFocus = true) {
    if (restoreFocus) trigger.current?.focus()
    setOpen(false)
  }

  useLayoutEffect(() => {
    if (!open) return
    function place() {
      if (!trigger.current) return
      const anchor = trigger.current.getBoundingClientRect()
      const actualWidth = Math.min(width, window.innerWidth - 16)
      const preferredLeft = align === 'right' ? anchor.right - actualWidth : anchor.left
      setPosition({
        width: actualWidth,
        left: Math.max(8, Math.min(preferredLeft, window.innerWidth - actualWidth - 8)),
        bottom: window.innerHeight - anchor.top + 8,
        maxHeight: Math.max(1, anchor.top - 16),
      })
    }
    function outside(event: Event) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      trigger.current?.focus()
      setOpen(false)
    }
    place()
    panel.current?.querySelector<HTMLElement>('[data-initial-focus]')?.focus({ preventScroll: true })
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('keydown', escape, true)
    window.addEventListener('resize', place)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('keydown', escape, true)
      window.removeEventListener('resize', place)
    }
  }, [align, open, width])

  return { root, trigger, panel, id, open, close, setOpen, position }
}

function stepChoice(event: KeyboardEvent, panel: HTMLElement | null, fromSearch = false) {
  const key = event.key
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && (fromSearch || (key !== 'Home' && key !== 'End'))) return
  const buttons = Array.from(panel?.querySelectorAll<HTMLButtonElement>('[data-choice]') || [])
  if (!buttons.length) return
  event.preventDefault()
  const target = event.target as HTMLElement
  const current = buttons.findIndex(button => button.closest('[data-choice-row]')?.contains(target))
  let index = key === 'Home' ? 0 : buttons.length - 1
  if (key === 'ArrowDown') index = (current + 1) % buttons.length
  if (key === 'ArrowUp') index = current < 0 ? buttons.length - 1 : (current - 1 + buttons.length) % buttons.length
  buttons[index].focus()
}

interface ModelPickerProps {
  providers: ProviderRecord[]
  models: ModelOption[]
  providerId: string
  modelId: string
  intelligence: IntelligenceLevel
  favorites: string[]
  onSelect: (providerId: string, modelId: string) => void
  onIntelligence: (level: IntelligenceLevel) => void
  onFavorites: (keys: string[]) => void
  onManage: () => void
}

export function ModelPicker({
  providers, models, providerId, modelId, intelligence, favorites, onSelect, onIntelligence, onFavorites, onManage,
}: ModelPickerProps) {
  // Single picker; phase controls which panel to render
  const [phase, setPhase] = useState<'mini' | 'full'>('mini')
  const picker = usePicker(phase === 'full' ? 424 : 240, 'right')
  const [query, setQuery] = useState('')
  const [providerFilter, setProviderFilter] = useState('')
  const [filter, setFilter] = useState<ModelFilter>('all')
  const [focusKey, setFocusKey] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const filterStrip = useRef<HTMLDivElement>(null)
  const [scrollHint, setScrollHint] = useState<'next' | 'back' | null>(null)
  const enabled = useMemo(() => providers.filter(provider => provider.enabled), [providers])
  const catalog = useMemo(() => {
    const byProvider = new Map(enabled.map(provider => [provider.id, provider.name]))
    const entries = new Map<string, ModelOption>()
    for (const model of models) {
      if (model.id && byProvider.has(model.providerId)) entries.set(modelKey(model.providerId, model.id), model)
    }
    for (const provider of enabled) {
      const key = modelKey(provider.id, provider.modelId)
      if (provider.modelId && !entries.has(key)) {
        entries.set(key, { id: provider.modelId, name: provider.modelId, providerId: provider.id, capabilities: {} })
      }
    }
    return Array.from(entries, ([key, model]) => ({ key, model, provider: byProvider.get(model.providerId)! }))
      .sort((a, b) => (a.model.name || a.model.id).localeCompare(b.model.name || b.model.id) || a.provider.localeCompare(b.provider))
  }, [enabled, models])
  const selectedKey = modelKey(providerId, modelId)
  const selected = catalog.find(item => item.key === selectedKey)
  const selectedName = selected?.model.name || modelId
  const favoriteSet = useMemo(() => new Set(favorites), [favorites])
  const scoped = providerFilter && enabled.some(p => p.id === providerFilter)
    ? catalog.filter(item => item.model.providerId === providerFilter) : catalog
  const term = query.trim().toLowerCase()
  const matches = term ? scoped.filter(({ model, provider }) =>
    [model.name, model.id, provider].some(text => text.toLowerCase().includes(term))) : scoped
  const filters = [
    { id: 'all' as const, name: 'All', icon: Grid2X2, count: matches.length },
    { id: 'favorites' as const, name: 'Favorites', icon: Star, count: matches.filter(item => favoriteSet.has(item.key)).length },
    ...capabilities.filter(cap => cap.alwaysShow || scoped.some(item => cap.matches(item.model)) || filter === cap.id)
      .map(cap => ({ ...cap, count: matches.filter(item => cap.matches(item.model)).length })),
  ]
  const capabilityFilter = capabilities.find(cap => cap.id === filter)
  const filtered = matches.filter(({ key, model }) =>
    filter === 'favorites' ? favoriteSet.has(key) : !capabilityFilter || capabilityFilter.matches(model))
  const pinned = filtered.filter(item => favoriteSet.has(item.key))
  const ordered = [...pinned, ...filtered.filter(item => !favoriteSet.has(item.key))]
  const tabKey = ordered.find(item => item.key === focusKey)?.key
    || ordered.find(item => item.key === selectedKey)?.key || ordered[0]?.key
  const sliderIndex = levels.indexOf(intelligence)
  const sliderFraction = sliderIndex / (levels.length - 1)

  function updateScrollHint() {
    const strip = filterStrip.current
    if (!strip) return
    const max = strip.scrollWidth - strip.clientWidth
    setScrollHint(max < 2 ? null : strip.scrollLeft >= max - 2 ? 'back' : 'next')
  }
  useLayoutEffect(() => {
    const strip = filterStrip.current
    if (!picker.open || phase !== 'full' || !strip) return
    updateScrollHint()
    const observer = new ResizeObserver(updateScrollHint)
    observer.observe(strip)
    return () => observer.disconnect()
  }, [picker.open, phase, filters.length])

  function openMini() {
    setPhase('mini')
    picker.setOpen(true)
  }
  function openFull() {
    setQuery('')
    setFocusKey(selectedKey)
    setPhase('full')
    picker.setOpen(true)
  }
  function goBack() {
    setPhase('mini')
    picker.setOpen(true)
  }
  function manage() {
    picker.close(false)
    onManage()
  }
  function toggleFavorite(key: string) {
    const removing = favoriteSet.has(key)
    if (filter === 'favorites' && removing) search.current?.focus()
    onFavorites(removing ? favorites.filter(item => item !== key) : [...favorites, key])
  }
  function choose(model: ModelOption) {
    onSelect(model.providerId, model.id)
    picker.close()
  }

  return <div className="cp-root cp-model-root" ref={picker.root}>
    <button type="button" className="cp-trigger cp-model-trigger" ref={picker.trigger}
      aria-haspopup="dialog" aria-expanded={picker.open} aria-controls={picker.open ? picker.id : undefined}
      aria-label={`Select model, ${selectedName || 'no model selected'}, ${levelNames[intelligence]} intelligence`}
      title={`${selectedName || 'Select a model'} · ${levelNames[intelligence]} intelligence`}
      onClick={() => picker.open ? picker.close() : openMini()}
      onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); openMini() } }}>
      <span className="cp-truncate">{selectedName || 'Select model'}</span>
      <strong>{levelNames[intelligence]}</strong><ChevronDown size={12} aria-hidden="true" />
    </button>

    {picker.open && phase === 'mini' && <div id={picker.id} role="dialog" aria-label="Model & intelligence" ref={picker.panel}
      className="cp-popup cp-mini-popup" style={picker.position}>
      <div className="cp-mini-header">
        <strong className="cp-mini-level">{levelNames[intelligence]}</strong>
        <button type="button" className="cp-mini-model-btn" title="Choose a different model"
          onClick={event => { event.stopPropagation(); openFull() }}>
          <span className="cp-truncate">{selectedName || 'Select model'}</span>
          <ChevronRight size={13} aria-hidden="true" />
        </button>
        <button type="button" className="cp-icon cp-mini-reset" aria-label="Reset intelligence to Medium"
          title="Reset intelligence to Medium" onClick={() => onIntelligence('medium')}>
          <RotateCcw size={13} aria-hidden="true" />
        </button>
      </div>
      <div className="cp-slider cp-mini-slider" style={{ '--cp-progress': `calc(${sliderFraction * 100}% + ${10 - sliderFraction * 20}px)` } as CSSProperties}>
        <div className="cp-slider-track" aria-hidden="true">{levels.map((level, index) =>
          <i key={level} className={index <= sliderIndex ? 'is-active' : undefined} />)}</div>
        <input type="range" data-initial-focus aria-label="Intelligence level" aria-valuetext={levelNames[intelligence]}
          min={0} max={levels.length - 1} step={1} value={sliderIndex}
          onChange={event => onIntelligence(levels[Number(event.target.value)])} />
      </div>
    </div>}

    {picker.open && phase === 'full' && <div id={picker.id} role="dialog" aria-label="Choose a model" ref={picker.panel}
      className="cp-popup cp-model-popup" style={picker.position}>
      <div className="cp-search-line">
        <button type="button" className="cp-icon cp-back-btn" aria-label="Back" title="Back to intelligence"
          onClick={goBack}><ChevronLeft size={15} aria-hidden="true" /></button>
        <label className="cp-search"><Search size={15} aria-hidden="true" />
          <input type="search" ref={search} data-initial-focus aria-label="Search models" placeholder="Search models..."
            value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter' && ordered[0]) { event.preventDefault(); choose(ordered[0].model) }
              else stepChoice(event, picker.panel.current, true)
            }} />
        </label>
        {enabled.length > 1 && <label className={`cp-provider-select ${providerFilter ? 'is-filtered' : ''}`}
          title={enabled.find(provider => provider.id === providerFilter)?.name || 'Filter by provider'}>
          <Layers3 size={15} aria-hidden="true" />
          <select aria-label="Filter by provider" value={providerFilter} onChange={event => { setProviderFilter(event.target.value); setFilter('all') }}>
            <option value="">All providers</option>
            {enabled.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
          </select>
        </label>}
        <button type="button" className="cp-icon" aria-label="Manage providers and models" title="Manage providers and models"
          onClick={manage}><Settings2 size={15} aria-hidden="true" /></button>
      </div>
      <div className="cp-filter-bar">
        <div className="cp-filters" ref={filterStrip} onScroll={updateScrollHint} role="group" aria-label="Filter models">
          {filters.map(({ id, name, count, icon: Icon }) => <button type="button" key={id}
            aria-pressed={filter === id} onClick={() => setFilter(id)}>
            <Icon size={13} aria-hidden="true" />{name}<small>{count}</small>
          </button>)}
        </div>
        {scrollHint && <button type="button" className="cp-filters-scroll cp-icon"
          title={scrollHint === 'next' ? 'More model filters' : 'Previous model filters'}
          aria-label={scrollHint === 'next' ? 'More model filters' : 'Previous model filters'}
          onClick={() => filterStrip.current?.scrollTo({ left: scrollHint === 'next' ? filterStrip.current.scrollWidth : 0, behavior: 'smooth' })}>
          {scrollHint === 'next' ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
        </button>}
      </div>
      <div className="cp-model-list" role="group" aria-label="Available models" onKeyDown={event => stepChoice(event, picker.panel.current)}>
        {ordered.map(({ model, key, provider }, index) => {
          const name = model.name || model.id
          const isFavorite = favoriteSet.has(key)
          const context = model.contextWindow ? `${amounts.format(model.contextWindow)} context` : ''
          const info = [
            provider, model.id, context,
            model.capabilities.input?.length && `Input: ${model.capabilities.input.join(', ')}`,
            model.capabilities.output?.length && `Output: ${model.capabilities.output.join(', ')}`,
            ...capabilities.filter(cap => cap.matches(model)).map(cap => cap.name),
          ].filter(Boolean).join(' · ')
          return <Fragment key={key}>
            {(index === 0 || index === pinned.length) && <div className="cp-group-label">{isFavorite ? 'Favorites' : 'Models'}</div>}
            <div className="cp-model-row" data-choice-row data-selected={key === selectedKey} onFocus={() => setFocusKey(key)}>
              <button type="button" data-choice tabIndex={tabKey === key ? 0 : -1}
                className="cp-model-choice" aria-label={`${name}, ${provider}`} aria-pressed={key === selectedKey} title={info}
                onClick={() => choose(model)}>
                <span className="cp-model-glyph">{key === selectedKey ? <Check size={13} /> : <Box size={13} />}</span>
                <span className="cp-model-copy"><strong>{name}</strong><small>{[provider, context].filter(Boolean).join(' · ')}</small></span>
                <span className="cp-capabilities" aria-hidden="true">
                  {capabilities.filter(cap => cap.matches(model)).map(({ id, name: label, icon: Icon }) =>
                    <span key={id} title={label}><Icon size={13} /></span>)}
                </span>
              </button>
              <button type="button" className="cp-star" aria-label={`${isFavorite ? 'Unstar' : 'Star'} ${name}, ${provider}`}
                title={isFavorite ? 'Remove from favorites' : 'Add to favorites'} aria-pressed={isFavorite}
                tabIndex={tabKey === key ? 0 : -1} onClick={() => toggleFavorite(key)}>
                <Star size={16} aria-hidden="true" />
              </button>
            </div>
          </Fragment>
        })}
        {!ordered.length && <div className="cp-empty">
          <Box size={19} aria-hidden="true" />
          <strong>{!catalog.length ? 'No models available' : filter === 'favorites' && !term ? 'No favorites here yet' : 'No matching models'}</strong>
          {!catalog.length
            ? <button type="button" onClick={manage}>Manage providers</button>
            : <button type="button" onClick={() => { setQuery(''); setFilter('all'); setProviderFilter(''); search.current?.focus() }}>Show all models</button>}
        </div>}
      </div>
      <div className="cp-level">
        <div className="cp-level-heading">
          <label htmlFor={`${picker.id}-effort`} title="Intelligence level">{levelNames[intelligence]}<span>intelligence</span></label>
          {selectedName && <span className="cp-truncate" title={modelId}>{modelId}</span>}
        </div>
        <div className="cp-slider" style={{ '--cp-progress': `calc(${sliderFraction * 100}% + ${10 - sliderFraction * 20}px)` } as CSSProperties}>
          <div className="cp-slider-track" aria-hidden="true">{levels.map((level, index) =>
            <i key={level} className={index <= sliderIndex ? 'is-active' : undefined} />)}</div>
          <input type="range" id={`${picker.id}-effort`} aria-label="Intelligence level" aria-valuetext={levelNames[intelligence]}
            min={0} max={levels.length - 1} step={1} value={sliderIndex}
            onChange={event => onIntelligence(levels[Number(event.target.value)])} />
        </div>
      </div>
    </div>}
  </div>
}

export function AccessPicker({ mode, onMode }: { mode: ChatMode; onMode: (mode: ChatMode) => void }) {
  const picker = usePicker(326, 'left')
  const active = accessOptions.find(option => option.mode === mode)!
  const [focusMode, setFocusMode] = useState<ChatMode>(mode)
  function openPicker() {
    setFocusMode(mode)
    picker.setOpen(true)
  }
  return <div className="cp-root cp-access-root" ref={picker.root}>
    <button type="button" ref={picker.trigger} className="cp-trigger cp-access-trigger" data-mode={mode}
      title="Session access" aria-label={`Session access, ${active.name}`} aria-haspopup="menu" aria-expanded={picker.open}
      aria-controls={picker.open ? picker.id : undefined} onClick={() => picker.open ? picker.close() : openPicker()}
      onKeyDown={event => { if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); openPicker() } }}>
      {mode === 'full_access' ? <ShieldAlert size={14} aria-hidden="true" /> : <Shield size={14} aria-hidden="true" />}<span>{active.name}</span>
    </button>
    {picker.open && <div ref={picker.panel} id={picker.id} role="menu" aria-label="Session access"
      className="cp-popup cp-access-popup" style={picker.position} onKeyDown={event => stepChoice(event, picker.panel.current)}>
      <div className="cp-access-title" aria-hidden="true">Access</div>
      {accessOptions.map(({ mode: value, name, icon: Icon, description }) => <button key={value} type="button"
        className="cp-access-choice" role="menuitemradio" aria-checked={value === mode}
        data-choice data-choice-row data-mode={value} data-initial-focus={value === mode ? true : undefined}
        tabIndex={focusMode === value ? 0 : -1} onFocus={() => setFocusMode(value)}
        onClick={() => { onMode(value); picker.close() }}>
        <Icon size={16} aria-hidden="true" />
        <span><strong>{name}</strong><small>{description}</small></span>
        {value === mode && <Check className="cp-access-check" size={15} aria-hidden="true" />}
      </button>)}
    </div>}
  </div>
}

export function ProjectPicker({
  workspacePath,
  recentWorkspaces,
  onSelect,
  onClear,
  onBrowse,
}: {
  workspacePath?: string
  recentWorkspaces: string[]
  onSelect: (path: string) => void
  onClear?: () => void
  onBrowse: () => void
}) {
  const picker = usePicker(336, 'left')
  const paths = useMemo(
    () => [...new Set([workspacePath, ...recentWorkspaces].filter((p): p is string => Boolean(p)))],
    [workspacePath, recentWorkspaces],
  )
  const [focusIndex, setFocusIndex] = useState(0)
  const label = workspacePath ? folderName(workspacePath) : 'No project'

  function openPicker() {
    const activeIdx = workspacePath ? paths.indexOf(workspacePath) : 0
    setFocusIndex(activeIdx >= 0 ? activeIdx : 0)
    picker.setOpen(true)
  }

  return (
    <div className="cp-root cp-project-root" ref={picker.root}>
      <button
        type="button"
        ref={picker.trigger}
        className="cp-trigger cp-project-trigger"
        title={workspacePath ? `Project: ${workspacePath}` : 'No project (general chats go to Recents)'}
        aria-label={`Select project, ${label}`}
        aria-haspopup="menu"
        aria-expanded={picker.open}
        aria-controls={picker.open ? picker.id : undefined}
        onClick={() => (picker.open ? picker.close() : openPicker())}
        onKeyDown={event => {
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            openPicker()
          }
        }}
      >
        <Folder size={14} aria-hidden="true" />
        <span className="cp-truncate">{label}</span>
        <ChevronDown size={11} aria-hidden="true" />
      </button>
      {picker.open && (
        <div
          ref={picker.panel}
          id={picker.id}
          role="menu"
          aria-label="Select project"
          className="cp-popup cp-project-popup"
          style={picker.position}
          onKeyDown={event => stepChoice(event, picker.panel.current)}
        >
          <div className="cp-access-title" aria-hidden="true">Project folder</div>
          <div className="cp-project-list">
            {onClear && (
              <button
                type="button"
                className="cp-project-none"
                role="menuitemradio"
                aria-checked={!workspacePath}
                data-choice
                data-choice-row
                data-initial-focus={!workspacePath ? true : undefined}
                tabIndex={!workspacePath ? 0 : -1}
                title="No project (chats appear in Recents)"
                onClick={() => {
                  picker.close(false)
                  onClear()
                }}
              >
                <MessageCircle size={15} aria-hidden="true" />
                <span>
                  <strong>No project</strong>
                  <small>General chat · saved under Recents</small>
                </span>
                {!workspacePath && <Check className="cp-access-check" size={15} aria-hidden="true" />}
              </button>
            )}
            {paths.map((path, index) => {
              const selected = path === workspacePath
              return (
                <button
                  key={path}
                  type="button"
                  className="cp-project-choice"
                  role="menuitemradio"
                  aria-checked={selected}
                  data-choice
                  data-choice-row
                  data-initial-focus={selected ? true : undefined}
                  tabIndex={focusIndex === index ? 0 : -1}
                  onFocus={() => setFocusIndex(index)}
                  title={path}
                  onClick={() => {
                    picker.close(false)
                    onSelect(path)
                  }}
                >
                  <Folder size={15} aria-hidden="true" />
                  <span>
                    <strong>{folderName(path)}</strong>
                    <small>{path}</small>
                  </span>
                  {selected && <Check className="cp-access-check" size={15} aria-hidden="true" />}
                </button>
              )
            })}
            {!paths.length && !onClear && <p className="cp-project-empty">No recent project folders yet.</p>}
          </div>
          <div className="cp-project-footer">
            <button
              type="button"
              className="cp-project-browse"
              role="menuitem"
              data-choice
              data-choice-row
              data-initial-focus={!paths.length ? true : undefined}
              onClick={() => {
                picker.close(false)
                onBrowse()
              }}
            >
              <FolderPlus size={15} aria-hidden="true" />
              <span>Open project folder…</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
