import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, ExternalLink, LoaderCircle, Plug, Unplug, X } from 'lucide-react'
import type { PluginAccount, PluginConnectInput, PluginService } from '@shared/contracts'
import { isMicrosoftPlugin } from '@shared/contracts'
import { PluginCatalog, PluginIcon, type CatalogActions } from './PluginCatalog'
import { catalogPlugins } from './catalog/catalog'
import './plugins.css'

const services = {
  gmail: { name: 'Gmail', description: 'Search mail and read message details.', access: 'Enable the Gmail API and allow read-only mail access.' },
  meet: { name: 'Google Meet', description: 'Look up conference records and meeting times.', access: 'Enable the Google Meet REST API and allow read access to meeting records.' },
  cloudflare: { name: 'Cloudflare', description: 'List zones available to your account.', access: 'Create an API token with Zone Read permission for the zones you want to share.' },
  vercel: { name: 'Vercel', description: 'List projects in a personal or team account.', access: 'Create an access token scoped to the Vercel account or team you want to use.' },
  'outlook-email': { name: 'Outlook Email', description: 'Read inbox subjects, senders and received times.', access: 'Grant the delegated Microsoft Graph Mail.ReadBasic permission.' },
  'outlook-calendar': { name: 'Outlook Calendar', description: 'Read calendar event names and times.', access: 'Grant the delegated Microsoft Graph Calendars.ReadBasic permission.' },
  sharepoint: { name: 'SharePoint', description: 'Find SharePoint sites available to your organization account.', access: 'Use a work or school account with delegated Sites.Read.All. Your administrator may need to approve access.' },
  teams: { name: 'Microsoft Teams', description: 'List the teams you belong to.', access: 'Use a work or school account with the delegated Team.ReadBasic.All permission.' },
} as const
const serviceIds = Object.keys(services) as PluginService[]
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'The connection request failed.'

function ConnectAccount({ service, onClose, onConnected }: {
  service: PluginService
  onClose: () => void
  onConnected: (account: PluginAccount) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const connecting = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const google = service === 'gmail' || service === 'meet'
  const microsoft = isMicrosoftPlugin(service)
  const oauth = google || microsoft
  const entry = services[service]
  const credentialsUrl = google ? 'https://console.cloud.google.com/apis/credentials'
    : microsoft ? 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade'
    : service === 'cloudflare' ? 'https://dash.cloudflare.com/profile/api-tokens' : 'https://vercel.com/account/tokens'
  useEffect(() => {
    const el = dialog.current
    el?.showModal()
    return () => el?.close()
  }, [])

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (connecting.current) return
    const data = new FormData(event.currentTarget)
    const field = (key: string) => String(data.get(key) ?? '').trim()
    const input: PluginConnectInput = { service, label: field('label') }
    if (oauth) {
      input.clientId = field('clientId')
      if (google) input.clientSecret = field('clientSecret')
      if (microsoft) input.tenantId = field('tenantId') || undefined
    } else {
      input.token = field('token')
      if (service === 'vercel') input.teamId = field('teamId') || undefined
    }
    connecting.current = true
    setPending(true)
    setError('')
    try { onConnected(await window.lumas.pluginConnectAccount(input)) }
    catch (reason) { setError(errorMessage(reason)) }
    finally { connecting.current = false; setPending(false) }
  }

  async function close() {
    if (!connecting.current) return onClose()
    if (oauth) {
      try { await window.lumas.pluginCancelConnect() }
      catch (reason) { setError(errorMessage(reason)) }
    }
  }

  return <dialog ref={dialog} className="sk-editor plugin-dialog" aria-labelledby="plugin-connect-title"
    onCancel={event => { event.preventDefault(); void close() }}>
    <form onSubmit={event => void connect(event)} autoComplete="off">
      <header className="sk-editor-head"><h2 id="plugin-connect-title">Connect {entry.name}</h2>
        <button type="button" className="sk-icon" aria-label="Close" onClick={() => void close()} disabled={pending && !oauth}><X size={17}/></button>
      </header>
      <p className="plugin-help">{entry.access} {google && 'In Google Cloud, configure the OAuth consent screen and create a Desktop app OAuth client. If the app is in testing, add your address as a test user.'}</p>
      {microsoft && <p className="plugin-help">In your Microsoft Entra app registration, add the Mobile and desktop applications platform with the redirect URI <code>http://localhost/oauth/callback</code>. For a single-tenant app, enter its directory ID below.</p>}
      <a className="plugin-external" href={credentialsUrl} target="_blank" rel="noreferrer">
        {google ? 'Google Cloud credentials' : microsoft ? 'Microsoft Entra app registrations' : entry.name + ' token settings'} <ExternalLink size={12}/>
      </a>
      <fieldset disabled={pending}><div className="sk-fields">
        <label>Account label<input name="label" required maxLength={100} placeholder="e.g. Work" autoFocus/></label>
        {oauth ? <>
          <label>{microsoft ? 'Application (client) ID' : 'Desktop client ID'}<input name="clientId" required spellCheck={false}/></label>
          {google && <label>Desktop client secret<input name="clientSecret" type="password" required/></label>}
          {microsoft && <label>Directory (tenant) ID, if required<input name="tenantId" spellCheck={false}/></label>}
        </> : <>
          <label>API token<input name="token" type="password" required/></label>
          {service === 'vercel' && <label>Team ID (optional)<input name="teamId" placeholder="team_…" spellCheck={false}/></label>}
        </>}
      </div></fieldset>
      {error && <p role="alert" className="sk-error">{error}</p>}
      {pending && <p role="status" className="sk-note">{oauth ? 'Finish sign-in in your browser. This request expires in three minutes.' : 'Verifying access…'}</p>}
      <footer className="sk-editor-foot"><div className="sk-actions">
        <button type="button" className="sk-button" onClick={() => void close()} disabled={pending && !oauth}>{pending && oauth ? 'Cancel sign-in' : 'Cancel'}</button>
        <button type="submit" className="sk-button sk-primary" disabled={pending}>{pending && <LoaderCircle size={14} className="spin"/>}
          {google ? 'Continue with Google' : microsoft ? 'Continue with Microsoft' : 'Verify and connect'}</button>
      </div></footer>
    </form>
  </dialog>
}

export function PluginAccounts(actions: CatalogActions) {
  const [accounts, setAccounts] = useState<PluginAccount[]>([])
  const [loading, setLoading] = useState(true)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [selected, setSelected] = useState<PluginService>()
  const [pending, setPending] = useState('')
  const [removing, setRemoving] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    window.lumas.pluginListAccounts().then(list => { if (active) setAccounts(list) })
      .catch(reason => { if (active) setError(errorMessage(reason)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [loadAttempt])

  async function update(account: PluginAccount, action: 'toggle' | 'verify' | 'disconnect') {
    setPending(account.id)
    setNotice('')
    setError('')
    try {
      if (action === 'toggle') {
        await window.lumas.pluginSetAccountEnabled(account.id, !account.enabled)
        setAccounts(list => list.map(item => item.id === account.id ? { ...item, enabled: !account.enabled } : item))
      } else if (action === 'verify') {
        await window.lumas.pluginTestAccount(account.id)
        setNotice(account.label + ' · Access verified.')
      } else {
        await window.lumas.pluginDisconnectAccount(account.id)
        setAccounts(list => list.filter(item => item.id !== account.id))
        setRemoving('')
        setNotice(account.label + ' disconnected from Lumas.')
      }
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setPending('') }
  }

  return <>
    <header className="sk-heading"><div><h1>Plugins</h1><p>Connect accounts and choose which tools are available in agent sessions.</p></div></header>
    <section className="sk-section" aria-labelledby="plugin-accounts"><div className="sk-section-head"><h2 id="plugin-accounts">Your accounts</h2></div>
      {loading ? <p role="status" className="sk-note">Loading accounts…</p> : accounts.length ? <ul className="sk-list plugin-account-list">{accounts.map(account => {
        const service = services[account.service]
        const plugin = catalogPlugins.find(item => item.id === account.service)
        return <li key={account.id}>
          <div className="plugin-account-row">
            {plugin && <PluginIcon plugin={plugin}/>}
            <span className="sk-copy"><strong>{account.label}</strong><small>{service.name} · {account.enabled ? 'Enabled' : 'Disabled'}</small></span>
            <div className="sk-actions">
              <button type="button" className="sk-button" disabled={Boolean(pending)}
                onClick={() => void update(account, 'verify')}>Verify access</button>
              <button type="button" className="sk-switch" role="switch" aria-label={'Enable ' + account.label} aria-checked={account.enabled}
                disabled={Boolean(pending)} onClick={() => void update(account, 'toggle')}><span/></button>
              <button type="button" className="sk-icon" aria-label={'Disconnect ' + account.label} title="Disconnect account"
                disabled={Boolean(pending)} onClick={() => setRemoving(account.id)}><Unplug size={15}/></button>
            </div>
          </div>
          {removing === account.id && <div className="plugin-disconnect">
            <p>Remove this account’s credentials from Lumas? You can revoke its authorization in {service.name} settings.</p>
            <div className="sk-actions"><button className="sk-button" disabled={Boolean(pending)} onClick={() => setRemoving('')}>Keep account</button>
              <button className="sk-button sk-delete" disabled={Boolean(pending)} onClick={() => void update(account, 'disconnect')}>Disconnect</button></div>
          </div>}
        </li>
      })}</ul> : !error && <div className="plugin-empty"><Plug size={18}/>No connected accounts</div>}
      {error && <p role="alert" className="sk-error">{error} <button className="sk-link" onClick={() => setLoadAttempt(attempt => attempt + 1)}>Reload accounts</button></p>}
      {notice && <p role="status" className="sk-notice"><Check size={14}/>{notice}</p>}
    </section>
    <PluginCatalog {...actions} nativeServices={serviceIds} onConnect={service => {
      setError('')
      setNotice('')
      setSelected(service)
    }}/>
    {selected && <ConnectAccount key={selected} service={selected} onClose={() => setSelected(undefined)} onConnected={account => {
      setAccounts(list => [...list.filter(item => item.id !== account.id), account])
      setNotice(account.label + ' connected.')
      setSelected(undefined)
    }}/>}
  </>
}
