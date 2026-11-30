import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight, Camera, Code2, ExternalLink, Globe2, Hand, LoaderCircle, MousePointer2, PanelBottomClose, RotateCw, X } from 'lucide-react'
import type { AppSettings, BrowserPageState } from '@shared/contracts'
import { NetworkInspector } from './NetworkInspector'
import './browser-panel.css'

const emptyPage: BrowserPageState = { url: '', title: '', loading: false, canGoBack: false, canGoForward: false }

export function BrowserPanel({
  obscured = false,
  onCapture,
  settings,
}: {
  obscured?: boolean
  onCapture?: (file: File) => void | Promise<void>
  settings?: AppSettings
}) {
  const [page, setPage] = useState(emptyPage)
  const [address, setAddress] = useState('')
  const [issue, setIssue] = useState('')
  const [capturing, setCapturing] = useState(false)
  const networkToolsActive = Boolean(settings?.browserNetworkTools)
  const [inspectorOpen, setInspectorOpen] = useState(networkToolsActive)
  const [autoSaveInfo, setAutoSaveInfo] = useState<{ path?: string; count?: number } | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const editing = useRef(false)

  function handleError(reason: unknown) {
    setIssue(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : 'Browser controls are unavailable.')
  }

  useEffect(() => {
    if (networkToolsActive) {
      setInspectorOpen(true)
    }
  }, [networkToolsActive])

  useEffect(() => {
    void window.lumas.browserNetGetAutoSavePath?.().then((path) => {
      if (path) setAutoSaveInfo({ path })
    }).catch(() => undefined)

    const unsubAutoSaved = window.lumas.onBrowserNetAutoSaved?.((data) => {
      setAutoSaveInfo(data)
    })
    return () => { unsubAutoSaved?.() }
  }, [])

  useEffect(() => {
    let active = true
    let updated = false
    const accept = (next: BrowserPageState) => {
      setPage(next)
      if (!editing.current) setAddress(next.url)
    }
    const detach = window.lumas.onBrowserState(next => {
      updated = true
      accept(next)
    })
    const focusAddress = () => {
      field.current?.focus()
      field.current?.select()
    }
    const unfocus = window.lumas.onBrowserAddressFocus(focusAddress)
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l' && !document.querySelector('dialog[open], [aria-modal="true"]')) {
        event.preventDefault()
        focusAddress()
      }
    }
    document.addEventListener('keydown', shortcut)
    window.lumas.browserState().then(next => {
      if (active && !updated) accept(next)
    }).catch(reason => { if (active) handleError(reason) })
    return () => { active = false; detach(); unfocus(); document.removeEventListener('keydown', shortcut) }
  }, [])

  useLayoutEffect(() => {
    if (!viewport.current || obscured || page.poppedOut) {
      void window.lumas.browserViewport(null).catch(handleError)
      return
    }
    const element = viewport.current
    let frame = 0
    let disposed = false
    const update = () => {
      if (disposed) return
      const { x, y, width, height } = element.getBoundingClientRect()
      void window.lumas.browserViewport({ x, y, width, height }).catch(reason => { if (!disposed) handleError(reason) })
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
    }
    update()
    const observer = new ResizeObserver(schedule)
    observer.observe(element)
    window.addEventListener('resize', schedule)
    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', schedule)
      observer.disconnect()
      void window.lumas.browserViewport(null).catch(() => undefined)
    }
  }, [obscured, page.poppedOut, inspectorOpen])

  function navigate(event: FormEvent) {
    event.preventDefault()
    if (!address.trim()) { field.current?.focus(); return }
    editing.current = false
    setIssue('')
    void window.lumas.browserNavigate(address.trim()).catch(handleError)
  }
  function command(action: 'back' | 'forward' | 'reload' | 'stop') {
    editing.current = false
    setIssue('')
    void window.lumas.browserCommand(action).catch(handleError)
  }

  async function attachScreenshot() {
    if (!onCapture || capturing) return
    setCapturing(true)
    setIssue('')
    try {
      const bytes = await window.lumas.browserCapture()
      const file = new File([new Uint8Array(bytes)], 'Browser screenshot.png', { type: 'image/png' })
      await onCapture(file)
    } catch (reason) { handleError(reason) }
    finally { setCapturing(false) }
  }

  async function toggleControl() {
    setIssue('')
    try {
      const next = await window.lumas.browserSetControl(page.controlMode === 'user' ? 'agent' : 'user')
      setPage(next)
    } catch (reason) { handleError(reason) }
  }

  async function togglePopout(open: boolean) {
    setIssue('')
    try {
      const next = await window.lumas.browserSetPopout(open)
      setPage(next)
    } catch (reason) { handleError(reason) }
  }

  const userInControl = page.controlMode === 'user'
  const agentActive = page.controlMode === 'agent'

  return <section className="browser-panel" aria-label="Browser">
    <div className="browser-toolbar">
      <button type="button" className="browser-icon" title="Back" aria-label="Browser back" disabled={!page.canGoBack} onClick={() => command('back')}><ArrowLeft size={17}/></button>
      <button type="button" className="browser-icon" title="Forward" aria-label="Browser forward" disabled={!page.canGoForward} onClick={() => command('forward')}><ArrowRight size={17}/></button>
      <button type="button" className="browser-icon" title={page.loading ? 'Stop page load' : 'Reload page'} aria-label={page.loading ? 'Stop page load' : 'Reload page'}
        disabled={!page.url} onClick={() => command(page.loading ? 'stop' : 'reload')}>{page.loading ? <X size={16}/> : <RotateCw size={15}/>}</button>
      <form className="browser-address" onSubmit={navigate}>
        {page.loading ? <LoaderCircle className="spin" size={15}/> : <Globe2 size={15}/>}
        <input ref={field} aria-label="Browser address" title="Address (Ctrl+L)" value={address} placeholder="Enter a website or localhost address"
          spellCheck={false} autoCapitalize="off" autoComplete="off" onChange={event => { editing.current = true; setAddress(event.target.value) }}
          onKeyDown={event => { if (event.key === 'Escape') { editing.current = false; setAddress(page.url); setIssue(''); field.current?.select() } }}/>
        <button type="submit" className="browser-icon" title="Go to address" aria-label="Go to address" disabled={!address.trim()}><ArrowRight size={15}/></button>
      </form>
      <button
        type="button"
        className={`browser-control-btn${userInControl ? ' user-active' : agentActive ? ' agent-active' : ''}`}
        title={userInControl ? 'Hand browser control back to agent' : 'Take manual control of browser'}
        onClick={() => void toggleControl()}
      >
        {userInControl ? <MousePointer2 size={14}/> : <Hand size={14}/>}
        <span>{userInControl ? 'Hand back to agent' : 'Take control'}</span>
      </button>
      <button
        type="button"
        className="browser-icon"
        title={page.poppedOut ? 'Dock back inside Lumas' : 'Open in separate Agent Browser window'}
        aria-label={page.poppedOut ? 'Dock back inside Lumas' : 'Open in separate Agent Browser window'}
        onClick={() => void togglePopout(!page.poppedOut)}
      >
        {page.poppedOut ? <PanelBottomClose size={16}/> : <ExternalLink size={15}/>}
      </button>
      {onCapture && <button type="button" className="browser-icon" title="Attach screenshot to chat" aria-label="Attach screenshot to chat"
        disabled={capturing || !page.url || page.loading || !!page.error} onClick={() => void attachScreenshot()}>{capturing ? <LoaderCircle className="spin" size={16}/> : <Camera size={16}/>}</button>}
      {networkToolsActive && (
        <div
          className="browser-net-pill"
          title={`Browser Networking tools active: auto-saving all traffic to ${autoSaveInfo?.path || '.lumas/browser_network_capture.json'}`}
        >
          <span className="browser-net-dot" />
          <span>DevTools Active</span>
          {autoSaveInfo?.count != null && <span className="browser-net-count">{autoSaveInfo.count}</span>}
        </div>
      )}
      <button
        type="button"
        className={`browser-icon${inspectorOpen ? ' active' : ''}`}
        title={inspectorOpen ? 'Close Developer Inspector' : 'Inspect Element & Network Requests'}
        aria-label="Inspect Element & Network Requests"
        aria-pressed={inspectorOpen}
        onClick={() => setInspectorOpen(v => !v)}
      >
        <Code2 size={16}/>
      </button>
    </div>
    {issue && <div className="browser-issue" role="alert">{issue}<button className="browser-icon" aria-label="Dismiss browser error" onClick={() => setIssue('')}><X size={14}/></button></div>}
    <div className="browser-body">
      <div className="browser-viewport" ref={viewport} aria-label={page.title || 'Page content'}>
        {page.poppedOut ? (
          <div className="browser-placeholder">
            <ExternalLink size={27} strokeWidth={1.4}/>
            <h2>Open in Agent Browser window</h2>
            <p>{page.url || 'Browser window is detached so you can watch the agent cursor live alongside chat.'}</p>
            <div className="browser-placeholder-actions">
              <button onClick={() => void togglePopout(true)}>Bring window to front</button>
              <button onClick={() => void togglePopout(false)}>Dock back inside Lumas</button>
            </div>
          </div>
        ) : (page.error || !page.url) && <div className="browser-placeholder">
          <Globe2 size={27} strokeWidth={1.4}/>
          {page.error ? <><h2>Page unavailable</h2><p role="status">{page.error}</p><button onClick={() => command('reload')}>Try again</button></>
            : <><h2>Browser</h2><p>Open a website or preview a local development server.</p><div className="browser-placeholder-actions"><button onClick={() => field.current?.focus()}>Enter address</button><button onClick={() => void togglePopout(true)}>Open window</button></div></>}
        </div>}
      </div>
      {inspectorOpen && (
        <NetworkInspector
          onClose={() => setInspectorOpen(false)}
          autoSavePath={autoSaveInfo?.path}
        />
      )}
    </div>
  </section>
}
