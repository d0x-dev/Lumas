import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight, Box, ChevronRight, CircleAlert, FileText, FilePenLine, ListFilter, LoaderCircle,
  MessageSquare, Paperclip, Search, Settings2, Workflow, Wrench, X, Zap,
} from 'lucide-react'
import type { AppSettings, ChatMessage, ChatToolStep, ConversationSummary } from '@shared/contracts'
import './library.css'

type LibraryPage = 'search' | 'artifacts' | 'tasks' | 'workflows'
interface LibraryProps {
  page: LibraryPage
  conversations: ConversationSummary[]
  workflows: NonNullable<AppSettings['workflows']>
  onSession: (conversation: ConversationSummary) => void
  onWorkflow: (prompt: string) => void
  onManageWorkflows: () => void
}
const pageInfo = {
  search: { title: 'Search', placeholder: 'Search sessions and messages...', icon: Search, empty: 'No sessions yet' },
  artifacts: { title: 'Artifacts', placeholder: 'Search files and sessions...', icon: Box, empty: 'No artifacts yet' },
  tasks: { title: 'Tasks', placeholder: 'Search tool runs and sessions...', icon: Zap, empty: 'No recorded tool runs yet' },
  workflows: { title: 'Workflows', placeholder: 'Search workflows...', icon: Workflow, empty: 'No saved workflows yet' },
}
const statusNames: Record<ChatToolStep['status'], string> = {
  running: 'Running', awaiting_approval: 'Awaiting approval', complete: 'Completed', error: 'Failed',
}
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const batchSize = 4
const visiblePageSize = 60

interface HistoryResult {
  revision: string
  messages: ChatMessage[]
}

function useSessionHistory(conversations: ConversationSummary[], needed: boolean) {
  const cache = useRef(new Map<string, HistoryResult>())
  const [history, setHistory] = useState<ReadonlyMap<string, HistoryResult>>(() => new Map())
  const [failed, setFailed] = useState(0)
  const [loading, setLoading] = useState(false)
  const [retry, setRetry] = useState(0)
  const [live, setLive] = useState<Record<string, Record<string, ChatMessage>>>({})
  useEffect(() => {
    if (!needed) return
    let cancelled = false
    const active = new Set(conversations.map(conversation => conversation.id))
    for (const id of cache.current.keys()) if (!active.has(id)) cache.current.delete(id)
    const pending = conversations.filter(conversation => cache.current.get(conversation.id)?.revision !== conversation.updatedAt)
    setHistory(new Map(cache.current))
    setFailed(0)
    setLoading(pending.length > 0)
    async function read() {
      let errors = 0
      for (let i = 0; i < pending.length; i += batchSize) {
        const group = pending.slice(i, i + batchSize)
        const results = await Promise.allSettled(group.map(conversation => window.lumas.getMessages(conversation.id)))
        if (cancelled) return
        results.forEach((result, index) => {
          const conversation = group[index]
          if (result.status === 'fulfilled') cache.current.set(conversation.id, { revision: conversation.updatedAt, messages: result.value })
          else errors++
        })
      }
      if (!cancelled) { setHistory(new Map(cache.current)); setFailed(errors); setLoading(false) }
    }
    void read()
    return () => { cancelled = true }
  }, [conversations, needed, retry])
  useEffect(() => {
    if (!needed) return
    return window.lumas.onChatEvent(event => {
      if (event.type !== 'message' && event.type !== 'tool_step') return
      const conversationId = event.type === 'message' ? event.message.conversationId : event.conversationId
      setLive(current => {
        const session = current[conversationId] || {}
        if (event.type === 'message') return { ...current, [conversationId]: { ...session, [event.message.id]: event.message } }
        const previous = session[event.messageId] || cache.current.get(conversationId)?.messages.find(message => message.id === event.messageId)
        const message: ChatMessage = previous || {
          id: event.messageId, conversationId, role: 'assistant', createdAt: new Date().toISOString(), content: '',
        }
        const steps = [...(message.steps || [])]
        const index = steps.findIndex(step => step.id === event.step.id)
        if (index < 0) steps.push(event.step)
        else steps[index] = event.step
        return { ...current, [conversationId]: { ...session, [message.id]: { ...message, steps } } }
      })
    })
  }, [needed])
  const messages = useMemo(() => {
    const bySession = new Map<string, ChatMessage[]>()
    for (const conversation of conversations) {
      const saved = history.get(conversation.id)?.messages || []
      const updates = live[conversation.id]
      if (!updates) { bySession.set(conversation.id, saved); continue }
      const merged = new Map(saved.map(message => [message.id, message]))
      Object.values(updates).forEach(message => merged.set(message.id, message))
      bySession.set(conversation.id, [...merged.values()])
    }
    return bySession
  }, [conversations, history, live])
  return { messages, loading: needed && loading, failed: needed ? failed : 0, reload: () => setRetry(attempt => attempt + 1) }
}

interface SessionRow {
  key: string
  conversation: ConversationSummary
  createdAt: string
  title: string
  detail: string
  kind: 'session' | 'message' | 'attached' | 'written' | 'edited' | 'task'
  status?: ChatToolStep['status']
}

function excerpt(text: string, match: string) {
  const line = text.replace(/\s+/g, ' ').trim()
  const index = line.toLowerCase().indexOf(match)
  const start = Math.max(0, index - 38)
  return (start ? '…' : '') + line.slice(start, start + 180) + (line.length > start + 180 ? '…' : '')
}
function fileName(path: string) { return path.split(/[\\/]/).filter(Boolean).at(-1) || path }
function recordedRows(page: LibraryPage, conversations: ConversationSummary[], messages: Map<string, ChatMessage[]>, term: string) {
  const rows: SessionRow[] = []
  for (const conversation of conversations) {
    const title = conversation.title || 'Untitled session'
    const workspace = conversation.workspacePath || ''
    if (page === 'search' && (!term || title.toLowerCase().includes(term) || workspace.toLowerCase().includes(term))) {
      rows.push({ key: conversation.id, conversation, title, detail: workspace || 'Session', kind: 'session', createdAt: conversation.updatedAt })
    }
    if (page === 'search' && !term) continue
    for (const message of messages.get(conversation.id) || []) {
      const base = { conversation, createdAt: message.createdAt }
      if (page === 'search') {
        if (message.content.toLowerCase().includes(term)) rows.push({
          ...base, key: message.id, kind: 'message', title, detail: excerpt(message.content, term),
        })
        continue
      }
      if (page === 'artifacts') {
        message.attachments?.forEach((attachment, index) => {
          const source = attachment.path && attachment.path !== attachment.name ? attachment.path : attachment.mimeType
          rows.push({ ...base, key: `${message.id}-a${index}`, kind: 'attached', title: attachment.name, detail: source || '' })
        })
      }
      for (const step of message.steps || []) {
        if (page === 'tasks') {
          rows.push({ ...base, key: step.id, kind: 'task', title: step.label || step.name, detail: step.command || step.detail || '', status: step.status })
        } else if (page === 'artifacts' && step.status === 'complete' && step.detail && (step.name === 'write_file' || step.name === 'edit_file')) {
          rows.push({ ...base, key: step.id, kind: step.name === 'write_file' ? 'written' : 'edited', title: fileName(step.detail), detail: step.detail })
        }
      }
    }
  }
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
const rowIcons = { session: MessageSquare, message: MessageSquare, task: Wrench, attached: Paperclip, written: FileText, edited: FilePenLine }
const artifactNames = { attached: 'Attachment', written: 'Written file', edited: 'Edited file' }

function LibraryView({ page, conversations, workflows, onSession, onWorkflow, onManageWorkflows }: LibraryProps) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(visiblePageSize)
  const term = useDeferredValue(query.trim().toLowerCase())
  const needed = page === 'tasks' || page === 'artifacts' || (page === 'search' && Boolean(term))
  const { messages, loading, failed, reload } = useSessionHistory(conversations, needed)
  const { title, placeholder, icon: PageIcon, empty } = pageInfo[page]
  const rows = useMemo(() => {
    if (page === 'workflows') return []
    const recorded = recordedRows(page, conversations, messages, page === 'search' ? term : '')
    if (page === 'search') return recorded
    return recorded.filter(row => (!filter || row.kind === filter || row.status === filter) && (!term ||
      [row.title, row.detail, row.conversation.title].some(value => value.toLowerCase().includes(term))))
  }, [page, conversations, messages, term, filter])
  const matchingWorkflows = workflows.filter(item => !term || [item.name, item.prompt].some(value => value.toLowerCase().includes(term)))
  const count = page === 'workflows' ? matchingWorkflows.length : rows.length
  const choices = page === 'artifacts' ? artifactNames : statusNames
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (page === 'search') inputRef.current?.focus() }, [page])

  return <section className="wl-page" aria-label={title}>
    <div className="wl-content">
      <header className="wl-header"><h1>{title}</h1>
        {page === 'workflows' && <button className="wl-button" type="button" onClick={onManageWorkflows}><Settings2 size={15} />Manage workflows</button>}
      </header>
      <div className="wl-toolbar">
        <label className="wl-search"><Search size={16} aria-hidden="true" />
          <input ref={inputRef} type="search" value={query} aria-label={placeholder.replace('...', '')} placeholder={placeholder}
            onChange={event => { setQuery(event.target.value); setLimit(visiblePageSize) }} />
        </label>
        {(page === 'artifacts' || page === 'tasks') &&
          <label className="wl-filter"><ListFilter size={15} aria-hidden="true" />
            <select value={filter} aria-label={page === 'tasks' ? 'Filter by status' : 'Filter by file activity'}
              onChange={event => { setFilter(event.target.value); setLimit(visiblePageSize) }}>
              <option value="">{page === 'tasks' ? 'All statuses' : 'All files'}</option>
              {Object.entries(choices).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>}
      </div>
      {failed > 0 && <div className="wl-alert" role="alert"><CircleAlert size={15} /><span>
        Could not load history for {failed} {failed === 1 ? 'session' : 'sessions'}.</span><button type="button" onClick={reload}>Retry</button></div>}
      {loading && <div className="wl-status" role="status"><LoaderCircle size={15} />Loading session history...</div>}
      {count > 0 && <>
        <div className="wl-group-heading">{page === 'search' && !term ? 'Recent sessions' : page === 'tasks' ? 'Tool runs' : page === 'artifacts' ? 'Session files' : page === 'workflows' ? 'Saved workflows' : 'Results'}<span>{count}</span></div>
        <ul className="wl-list">
          {page === 'workflows' ? matchingWorkflows.slice(0, limit).map(item => <li key={item.id}>
            <button type="button" className="wl-row" onClick={() => onWorkflow(item.prompt)} title={`Use ${item.name}`}>
              <span className="wl-glyph"><Workflow size={17} /></span>
              <span className="wl-copy"><strong>{item.name}</strong><span>{excerpt(item.prompt, term)}</span></span><ArrowRight size={15} aria-hidden="true" />
            </button>
          </li>) : rows.slice(0, limit).map(row => {
            const Icon = rowIcons[row.kind]
            const date = new Date(row.createdAt)
            const artifact = row.kind === 'attached' || row.kind === 'written' || row.kind === 'edited' ? artifactNames[row.kind] : ''
            const note = page === 'search' ? row.detail : [artifact, row.conversation.title || 'Untitled session', row.detail].filter(Boolean).join(' · ')
            return <li key={row.key}><button type="button" className="wl-row" title={note} onClick={() => onSession(row.conversation)}>
              <span className="wl-glyph"><Icon size={17} /></span>
              <span className="wl-copy"><strong>{row.title}</strong><span>{note}</span></span>
              {row.status && <span className="wl-task-status" data-status={row.status}>{statusNames[row.status]}</span>}
              {Number.isFinite(date.getTime()) && <time dateTime={row.createdAt}>{dateFormat.format(date)}</time>}
              <ChevronRight size={15} aria-hidden="true" />
            </button></li>
          })}
        </ul>
        {count > limit && <button className="wl-more wl-button" type="button" onClick={() => setLimit(value => value + visiblePageSize)}>Show more</button>}
      </>}
      {count === 0 && !loading && !failed && <div className="wl-empty" role="status">
        <PageIcon size={24} aria-hidden="true" /><h2>{term || filter ? 'No matching results' : empty}</h2>
        {(term || filter) && <button type="button" className="wl-button" onClick={() => { setQuery(''); setFilter(''); inputRef.current?.focus() }}><X size={14} />Clear filters</button>}
      </div>}
    </div>
  </section>
}

export function WorkspaceLibrary(props: LibraryProps) {
  return <LibraryView key={props.page} {...props} />
}
