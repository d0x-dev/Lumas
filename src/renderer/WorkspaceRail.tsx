import { useEffect, useRef, useState } from 'react'
import { Archive, BookOpen, Box, Check, ChevronDown, ChevronRight, Copy, Folder, FolderOpen, FolderPlus, GitBranch, Globe, LoaderCircle, Pin, Plug, Search, Settings2, SquarePen, Trash2, UserRound, Workflow, X, Zap } from 'lucide-react'
import type { AppSettings, ConversationSummary } from '@shared/contracts'

export type LibraryPage = 'search' | 'artifacts' | 'tasks' | 'workflows'
export type Page = 'chat' | 'providers' | 'bridge' | 'skills' | 'experts' | 'plugins' | 'browser' | LibraryPage
export function folderName(path?: string) {
  return path?.split(/[\\/]/).filter(Boolean).at(-1) || path || 'Local workspace'
}

export function LumasMark({ className = '' }: { className?: string }) {
  return <svg className={className} viewBox="0 0 100 100" fill="none" aria-hidden="true">
    <path d="M50 10 A40 40 0 1 0 88.5 60.5" stroke="currentColor" strokeWidth="12" strokeLinecap="round"/>
    <path d="M55 21 C56 37 62 43 78 44 C62 45 56 51 55 67 C54 51 48 45 32 44 C48 43 54 37 55 21 Z" fill="currentColor"/>
    <circle cx="81" cy="21" r="6.5" fill="var(--accent, #c4a6ef)"/>
  </svg>
}

const navigation = [
  { page: 'search', title: 'Search', icon: Search },
  { page: 'skills', title: 'Skills', icon: BookOpen },
  { page: 'experts', title: 'Experts', icon: UserRound },
  { page: 'plugins', title: 'Plugins', icon: Plug },
  { page: 'browser', title: 'Browser', icon: Globe },
  { page: 'artifacts', title: 'Artifacts', icon: Box },
  { page: 'tasks', title: 'Tasks', icon: Zap },
  { page: 'workflows', title: 'Workflows', icon: Workflow },
] as const

type RailProps = {
  page: Page; activeId?: string; path?: string; recentPaths: string[]; profile: string; profileColor?: string
  conversations: ConversationSummary[]; runningIds?: Set<string>; backgroundTaskCount?: number; onPage: (page: Page) => void; onNew: () => void
  onSelect: (conversation: ConversationSummary) => void; onDelete: (id: string) => void
  onRename: (conversation: ConversationSummary, title: string) => Promise<void>; onPin: (conversation: ConversationSummary) => void
  onArchive: (conversation: ConversationSummary, archived: boolean) => void; onBranch: (conversation: ConversationSummary) => void
  onOpen: () => void; onProject: (path: string) => void; onSettings: (section: string) => void
  settings?: AppSettings
}

export function WorkspaceRail(props: RailProps) {
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [recentsOpen, setRecentsOpen] = useState(true)
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; session: ConversationSummary }>()
  const [renameTarget, setRenameTarget] = useState<ConversationSummary>()
  const [renameValue, setRenameValue] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameError, setRenameError] = useState('')
  const renameInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(undefined)
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
    window.addEventListener('click', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('click', close); window.removeEventListener('blur', close); window.removeEventListener('keydown', key) }
  }, [contextMenu])
  useEffect(() => { if (renameTarget) requestAnimationFrame(() => { renameInput.current?.focus(); renameInput.current?.select() }) }, [renameTarget])
  const paths = [...new Set([props.path, ...props.recentPaths].filter((path): path is string => Boolean(path)))]
  const shownInProjects = new Set<string>()
  if (projectsOpen) {
    for (const path of paths) {
      if (path === props.path && !collapsed.includes(path)) {
        for (const session of props.conversations) {
          if (session.workspacePath === path && !session.archived) shownInProjects.add(session.id)
        }
      }
    }
  }
  const pinnedConversations = props.conversations.filter(session => session.pinned && !session.archived)
  const pinnedIds = new Set(pinnedConversations.map(session => session.id))
  const recentConversations = props.conversations.filter(session => !session.archived && !pinnedIds.has(session.id) && !shownInProjects.has(session.id))
  const archivedConversations = props.conversations.filter(session => session.archived)

  function sessionRow(session: ConversationSummary) {
    const active = props.page === 'chat' && props.activeId === session.id
    const running = Boolean(props.runningIds?.has(session.id))
    return <div key={session.id} className={`rail-session${active ? ' current' : ''}`} onContextMenu={event => {
      event.preventDefault()
      setContextMenu({ x: Math.min(event.clientX, window.innerWidth - 236), y: Math.min(event.clientY, window.innerHeight - 390), session })
    }}>
      <button type="button" title={session.title} aria-current={active ? 'page' : undefined} onClick={() => props.onSelect(session)}>
        {running && <LoaderCircle size={12} className="spin rail-running-icon" aria-label="Running" />}
        <span>{session.title}</span>
      </button>
      <button type="button" className="rail-delete" title={`Delete ${session.title}`} aria-label={`Delete ${session.title}`} onClick={() => props.onDelete(session.id)}><Trash2 size={12}/></button>
    </div>
  }
  return <aside className="workspace-rail" aria-label="Workspace sidebar">
    <nav className="rail-nav" aria-label="Main navigation">
      <button className="rail-new" onClick={props.onNew} title="New session (Ctrl+N)"><SquarePen size={15}/><span>New session</span><kbd>Ctrl N</kbd></button>
      {navigation.map(({ page, title, icon: Icon }) => (
        <button key={page} aria-current={props.page === page ? 'page' : undefined} onClick={() => props.onPage(page)}>
          <Icon size={15}/>
          <span>{title}</span>
          {page === 'tasks' && Boolean(props.backgroundTaskCount) && <small className="rail-task-count">{props.backgroundTaskCount} active</small>}
          {page === 'browser' && props.settings?.browserNetworkTools && (
            <span
              className="rail-browser-net-pill"
              title="Browser Networking tools active"
              style={{
                marginLeft: 'auto',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 10,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 9,
                background: 'rgba(239, 68, 68, 0.18)',
                color: '#f87171',
                border: '1px solid rgba(239, 68, 68, 0.4)',
              }}
            >
              <span style={{ width: 5, height: 5, borderRadius: '50%', background: '#ef4444' }} />
              NET
            </span>
          )}
        </button>
      ))}
    </nav>
    <div className="rail-scroll">
      {pinnedConversations.length > 0 && <><div className="rail-group-title"><button aria-expanded={pinnedOpen} onClick={() => setPinnedOpen(value => !value)}>{pinnedOpen ? <ChevronDown/> : <ChevronRight/>}<Pin size={12}/>Pinned</button></div>{pinnedOpen && <div className="rail-recents">{pinnedConversations.map(sessionRow)}</div>}</>}
      <div className="rail-group-title"><button aria-expanded={projectsOpen} onClick={() => setProjectsOpen(!projectsOpen)}>{projectsOpen ? <ChevronDown/> : <ChevronRight/>}Projects</button><button title="Open project folder" aria-label="Open project folder" onClick={props.onOpen}><FolderPlus size={14}/></button></div>
      {projectsOpen && <div className="rail-projects">
        {paths.length === 0 && <button className="rail-open-folder" onClick={props.onOpen}><FolderOpen size={15}/>Open project</button>}
        {paths.map(path => {
          const selected = path === props.path
          const expanded = !collapsed.includes(path) && selected
          const sessions = props.conversations.filter(session => session.workspacePath === path && !session.archived && !pinnedIds.has(session.id))
          return <div key={path}><div className={`rail-project${selected ? ' current' : ''}`}>
            <button className="rail-project-expand" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${folderName(path)}`} aria-expanded={expanded} onClick={() => {
              if (selected) setCollapsed(list => expanded ? [...list, path] : list.filter(item => item !== path))
              else { setCollapsed(list => list.filter(item => item !== path)); props.onProject(path) }
            }}>{expanded ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}</button>
            <button className="rail-project-name" title={path} onClick={() => props.onProject(path)}><Folder size={14}/><span>{folderName(path)}</span></button>
          </div>{expanded && sessions.length > 0 && <div className="rail-project-sessions">{sessions.map(sessionRow)}</div>}</div>
        })}
      </div>}
      <div className="rail-group-title"><button aria-expanded={recentsOpen} onClick={() => setRecentsOpen(!recentsOpen)}>{recentsOpen ? <ChevronDown/> : <ChevronRight/>}Recents</button></div>
      {recentsOpen && <div className="rail-recents">{recentConversations.length ? recentConversations.map(sessionRow) : <span className="rail-empty">{shownInProjects.size ? 'All recent chats are under the active project' : 'No recent sessions'}</span>}</div>}
      {archivedConversations.length > 0 && <><div className="rail-group-title"><button aria-expanded={archivedOpen} onClick={() => setArchivedOpen(value => !value)}>{archivedOpen ? <ChevronDown/> : <ChevronRight/>}Archived</button></div>{archivedOpen && <div className="rail-recents">{archivedConversations.map(sessionRow)}</div>}</>}
    </div>
    {contextMenu && <div className="rail-context-scrim" onContextMenu={event => event.preventDefault()}><div className="rail-context-menu" role="menu" aria-label={`Actions for ${contextMenu.session.title}`} style={{ left: contextMenu.x, top: contextMenu.y }} onClick={event => event.stopPropagation()}>
      <button role="menuitem" onClick={() => { setRenameValue(contextMenu.session.title); setRenameTarget(contextMenu.session); setContextMenu(undefined) }}>Rename</button>
      <button role="menuitem" onClick={() => { props.onPin(contextMenu.session); setContextMenu(undefined) }}><Pin size={14}/>{contextMenu.session.pinned ? 'Unpin' : 'Pin'}</button>
      <button role="menuitem" onClick={() => { props.onBranch(contextMenu.session); setContextMenu(undefined) }}><GitBranch size={14}/>Branch chat</button>
      <button role="menuitem" onClick={() => { void navigator.clipboard.writeText(contextMenu.session.title); setContextMenu(undefined) }}><Copy size={14}/>Copy chat title</button>
      <div className="rail-context-separator"/>
      {contextMenu.session.archived
        ? <button role="menuitem" onClick={() => { props.onArchive(contextMenu.session, false); setContextMenu(undefined) }}><Archive size={14}/>Restore from archive</button>
        : <button role="menuitem" onClick={() => { props.onArchive(contextMenu.session, true); setContextMenu(undefined) }}><Archive size={14}/>Archive</button>}
      <button role="menuitem" className="danger" onClick={() => { props.onDelete(contextMenu.session.id); setContextMenu(undefined) }}><Trash2 size={14}/>Permanently delete</button>
    </div></div>}
    {renameTarget && <div className="rail-rename-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !renameBusy) setRenameTarget(undefined) }}>
      <form className="rail-rename-dialog" aria-label="Rename chat" onSubmit={event => {
        event.preventDefault()
        const title = renameValue.trim()
        if (!title || renameBusy) return
        setRenameBusy(true)
        setRenameError('')
        void props.onRename(renameTarget, title).then(() => setRenameTarget(undefined)).catch(reason => {
          setRenameError(reason instanceof Error ? reason.message : 'Could not rename this chat.')
        }).finally(() => setRenameBusy(false))
      }}>
        <div className="rail-rename-heading"><strong>Rename chat</strong><button type="button" aria-label="Close rename dialog" disabled={renameBusy} onClick={() => setRenameTarget(undefined)}><X size={16}/></button></div>
        <input ref={renameInput} value={renameValue} maxLength={160} aria-label="Chat name" onChange={event => setRenameValue(event.target.value)} />
        {renameError && <p className="rail-rename-error" role="alert">{renameError}</p>}
        <div className="rail-rename-actions"><button type="button" disabled={renameBusy} onClick={() => setRenameTarget(undefined)}>Cancel</button><button type="submit" disabled={renameBusy || !renameValue.trim()}><Check size={14}/>{renameBusy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </div>}
    <div className="rail-account">
      <button className="rail-profile" onClick={() => props.onSettings('profile')} title="Profile"><span className="rail-avatar" style={props.profileColor ? { background: props.profileColor, color: '#fff', borderColor: 'transparent' } : undefined}>{props.profile.slice(0, 1).toUpperCase()}</span><strong>{props.profile}</strong></button>
      <button className="chrome-button" aria-label="Settings" title="Settings (Ctrl+,)" onClick={() => props.onSettings('general')}><Settings2 size={16}/></button>
    </div>
  </aside>
}
