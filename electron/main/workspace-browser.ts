import { app, BrowserWindow, dialog, nativeImage, session, WebContentsView, type NativeImage } from 'electron'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ATTACHMENT_LIMITS, type AppSettings, type BrowserCommand, type BrowserPageState, type BrowserViewport, type InspectedElementInfo, type NetworkRequest } from '../../src/shared/contracts'

const LOAD_TIMEOUT_MS = 30_000
const AGENT_ACTION_TIMEOUT_MS = 10_000
const USER_CONTROL_WAIT_MS = 120_000
const POPOUT_TOOLBAR_HEIGHT = 46
const NET_RING_MAX = 500       // max captured requests kept in memory
const NET_BODY_MAX = 65_536    // max response/request body chars stored (64 KB)

export type BrowserControlAction =
  | 'click'
  | 'click_at'
  | 'double_click'
  | 'right_click'
  | 'hover'
  | 'move'
  | 'type'
  | 'select'
  | 'scroll'
  | 'press'
  | 'drag'
  | 'back'
  | 'forward'
  | 'reload'
  | 'wait'
  | 'evaluate'

export interface BrowserControlOptions {
  action: BrowserControlAction
  selector?: string
  text?: string
  value?: string
  script?: string
  x?: number
  y?: number
  toX?: number
  toY?: number
  toSelector?: string
  clear?: boolean
  submit?: boolean
  amount?: number
  direction?: 'up' | 'down' | 'left' | 'right' | 'top' | 'bottom'
  waitMs?: number
}

function buildPopoutToolbarHtml(): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>Lumas Agent Browser</title>
<style>
  :root { color-scheme: dark; font-family: 'Segoe UI Variable', 'Segoe UI', sans-serif; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 46px; overflow: hidden; background: #161615; color: #ececeb; user-select: none; }
  .bar { height: 46px; display: flex; align-items: center; gap: 6px; padding: 0 10px; border-bottom: 1px solid #323231; }
  button { border: 1px solid transparent; background: transparent; color: #cccac9; border-radius: 7px; height: 30px; display: inline-flex; align-items: center; justify-content: center; gap: 5px; font-size: 12px; cursor: pointer; padding: 0 8px; }
  button:hover:not(:disabled) { background: #262625; color: #fff; }
  button:disabled { opacity: .35; cursor: default; }
  .icon { width: 28px; padding: 0; font-size: 14px; }
  form { flex: 1; display: flex; align-items: center; gap: 6px; min-width: 0; background: #222221; border: 1px solid #323231; border-radius: 8px; padding: 0 8px; height: 30px; }
  form:focus-within { border-color: #b081f5; }
  input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: #ececeb; font-size: 12.5px; }
  .pill { display: inline-flex; align-items: center; gap: 6px; padding: 0 9px; height: 26px; border-radius: 13px; font-size: 11.5px; font-weight: 500; border: 1px solid #323231; background: #222221; color: #a09f9b; white-space: nowrap; }
  .pill.agent { border-color: #5e448a; background: #27212d; color: #d8c3fa; }
  .pill.user { border-color: #6f5a38; background: #282218; color: #e6b984; }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  .ctrl { border-color: #454544; background: #262625; color: #ececeb; font-weight: 550; }
  .ctrl.user { border-color: #6b4e8f; background: #b081f5; color: #191420; }
  .ctrl.user:hover { background: #c4a6ef; color: #191420; }
</style>
</head>
<body>
  <div class="bar">
    <button type="button" id="back" class="icon" title="Back">&#8592;</button>
    <button type="button" id="fwd" class="icon" title="Forward">&#8594;</button>
    <button type="button" id="reload" class="icon" title="Reload">&#8635;</button>
    <form id="nav"><input id="url" spellcheck="false" placeholder="Enter URL..." /></form>
    <span id="status" class="pill"><span class="dot"></span><span id="statusText">Ready</span></span>
    <button type="button" id="ctrl" class="ctrl">Take control</button>
    <button type="button" id="dock" title="Dock back inside Lumas">Dock</button>
  </div>
  <script>
    const go = (action) => { location.href = 'lumas-action://' + action; };
    document.getElementById('back').onclick = () => go('back');
    document.getElementById('fwd').onclick = () => go('forward');
    document.getElementById('reload').onclick = () => go('reload');
    document.getElementById('dock').onclick = () => go('dock');
    document.getElementById('ctrl').onclick = () => go(document.getElementById('ctrl').dataset.mode === 'user' ? 'resume-agent' : 'take-control');
    document.getElementById('nav').onsubmit = (e) => {
      e.preventDefault();
      const val = document.getElementById('url').value.trim();
      if (val) go('go?u=' + encodeURIComponent(val));
    };
    window.__syncBar = (s) => {
      document.getElementById('back').disabled = !s.canGoBack;
      document.getElementById('fwd').disabled = !s.canGoForward;
      document.getElementById('reload').textContent = s.loading ? '✕' : '↻';
      const urlEl = document.getElementById('url');
      if (document.activeElement !== urlEl) urlEl.value = s.url || '';
      const pill = document.getElementById('status');
      const text = document.getElementById('statusText');
      const ctrl = document.getElementById('ctrl');
      pill.className = 'pill ' + (s.controlMode === 'agent' ? 'agent' : s.controlMode === 'user' ? 'user' : '');
      text.textContent = s.controlMode === 'user' ? 'You have control' : s.controlMode === 'agent' ? (s.agentNote || 'Agent arrow active') : 'Ready';
      ctrl.dataset.mode = s.controlMode === 'user' ? 'user' : 'agent';
      ctrl.className = 'ctrl' + (s.controlMode === 'user' ? ' user' : '');
      ctrl.textContent = s.controlMode === 'user' ? 'Hand back to agent' : 'Take control';
    };
  </script>
</body>
</html>`
}

const AGENT_CURSOR_INSTALL_SCRIPT = `(() => {
  if (window.__lumasAgentOverlay) return window.__lumasAgentOverlay;
  const host = document.documentElement || document.body;
  if (!host) return null;

  const cursor = document.createElement('div');
  cursor.id = '__lumas_agent_cursor__';
  cursor.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;opacity:0;transform:translate3d(-100px,-100px,0);transition:transform 220ms cubic-bezier(0.22,1,0.36,1),opacity 180ms ease;will-change:transform,opacity;';
  cursor.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" style="filter:drop-shadow(0 2px 5px rgba(0,0,0,.55))"><path d="M4 3L11.5 20.5L14.2 13.8L21 11.2L4 3Z" fill="#b081f5" stroke="#161615" stroke-width="1.6" stroke-linejoin="round"/></svg><div id="__lumas_agent_tag__" style="position:absolute;left:18px;top:16px;padding:2px 7px;border-radius:10px;background:#1e1a24;border:1px solid #8a5cd6;color:#f3ebff;font:600 10.5px/1.3 -apple-system,Segoe UI,sans-serif;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,.45);">Lumas</div>';

  const ring = document.createElement('div');
  ring.id = '__lumas_agent_ripple__';
  ring.style.cssText = 'position:fixed;left:0;top:0;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;border:2px solid #c4a6ef;background:rgba(176,129,245,0.22);z-index:2147483646;pointer-events:none;opacity:0;transform:scale(0.3);transition:transform 300ms ease-out,opacity 300ms ease-out;';

  const box = document.createElement('div');
  box.id = '__lumas_agent_highlight__';
  box.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:2px solid rgba(176,129,245,0.85);background:rgba(176,129,245,0.09);border-radius:4px;z-index:2147483645;pointer-events:none;opacity:0;transition:opacity 180ms ease;';

  host.appendChild(box);
  host.appendChild(ring);
  host.appendChild(cursor);

  let hideTimer;
  const api = {
    move(x, y, label, rect, pulse) {
      clearTimeout(hideTimer);
      cursor.style.opacity = '1';
      cursor.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
      const tag = document.getElementById('__lumas_agent_tag__');
      if (tag) tag.textContent = label || 'Lumas';
      if (rect && rect.width > 0 && rect.height > 0) {
        box.style.left = Math.round(rect.left) + 'px';
        box.style.top = Math.round(rect.top) + 'px';
        box.style.width = Math.round(rect.width) + 'px';
        box.style.height = Math.round(rect.height) + 'px';
        box.style.opacity = '1';
      } else {
        box.style.opacity = '0';
      }
      if (pulse) {
        ring.style.transition = 'none';
        ring.style.left = Math.round(x) + 'px';
        ring.style.top = Math.round(y) + 'px';
        ring.style.opacity = '1';
        ring.style.transform = 'scale(0.3)';
        void ring.offsetWidth;
        ring.style.transition = 'transform 320ms ease-out,opacity 320ms ease-out';
        ring.style.transform = 'scale(1.65)';
        ring.style.opacity = '0';
      }
      hideTimer = setTimeout(() => { box.style.opacity = '0'; }, 1200);
    },
    hide() {
      clearTimeout(hideTimer);
      cursor.style.opacity = '0';
      box.style.opacity = '0';
      ring.style.opacity = '0';
    }
  };
  window.__lumasAgentOverlay = api;
  return api;
})()`

export function normalizeBrowserAddress(address: string): string {
  return webAddress(address)
}

export function isLocalBrowserAddress(address: string): boolean {
  try {
    const parsed = new URL(webAddress(address))
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

function webAddress(address: string): string {
  const text = address.trim()
  const hostWithPort = /^(?:localhost|[\w-]+(?:\.[\w-]+)+|\[[\da-f:]+\]):\d+(?:[/?#]|$)/i.test(text)
  const local = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?=[:/?#]|$)/i.test(text) || hostWithPort
  const explicitScheme = /^[a-z][a-z\d+.-]*:/i.test(text) && !hostWithPort
  const candidate = explicitScheme ? text : (local ? 'http://' : 'https://') + text
  const url = URL.canParse(candidate) ? new URL(candidate) : undefined
  if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw new Error('Enter an HTTP or HTTPS address without embedded credentials.')
  }
  return url.href
}

async function raceAbortTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Aborted')
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    const guards: Promise<never>[] = [
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs)
      }),
    ]
    if (signal) {
      guards.push(
        new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
          signal.addEventListener('abort', onAbort, { once: true })
        }),
      )
    }
    return await Promise.race([promise, ...guards])
  } finally {
    if (timer) clearTimeout(timer)
    if (signal && onAbort) signal.removeEventListener('abort', onAbort)
  }
}

export class WorkspaceBrowser {
  private view?: WebContentsView
  private popoutWindow?: BrowserWindow
  private viewport: BrowserViewport | null = null
  private address = ''
  private title = ''
  private error?: string
  private loading = false
  private controlMode: 'idle' | 'agent' | 'user' = 'idle'
  private agentNote?: string
  private readonly controlWaiters = new Set<() => void>()
  private timer?: ReturnType<typeof setTimeout>

  // ── Network Inspector ──────────────────────────────────────────────────────
  private netRequests: NetworkRequest[] = []
  private netEpochById = new Map<string, number>()
  private navEpoch = 0
  private expectedLoadUrl?: string
  private netListeners = new Set<(req: NetworkRequest) => void>()
  private netEnabled = false
  private cdpAttached = false
  private autoSaveTimer?: NodeJS.Timeout
  private lastAutoSavePath?: string

  getAutoSavePath(): string | undefined {
    return this.lastAutoSavePath
  }

  isAutoSaveEnabled(): boolean {
    const s = this.getSettings?.()
    return Boolean(s?.browserNetworkTools)
  }

  triggerAutoSave(): void {
    if (this.autoSaveTimer) clearTimeout(this.autoSaveTimer)
    this.autoSaveTimer = setTimeout(() => {
      void this.performAutoSave()
    }, 350)
  }

  async performAutoSave(): Promise<string | undefined> {
    if (this.netRequests.length === 0) return undefined
    try {
      const s = this.getSettings?.()
      const wsPath = s?.workspacePath
      let targetDir: string
      if (wsPath && existsSync(wsPath)) {
        targetDir = join(wsPath, '.lumas')
      } else {
        targetDir = join(app.getPath('userData'), 'network-captures')
      }
      mkdirSync(targetDir, { recursive: true })
      const filePath = join(targetDir, 'browser_network_capture.json')
      const harPath = join(targetDir, 'browser_network_capture.har')
      const payload = {
        exportedAt: new Date().toISOString(),
        pageUrl: this.address,
        count: this.netRequests.length,
        requests: this.netRequests,
      }
      writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8')
      try {
        writeFileSync(harPath, JSON.stringify(buildHarArchive(this.netRequests), null, 2), 'utf8')
      } catch {
        // Har export best effort
      }
      this.lastAutoSavePath = filePath
      if (!this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
        this.window.webContents.send('lumas:browser:netAutoSaved', { path: filePath, count: this.netRequests.length })
      }
      return filePath
    } catch (err) {
      console.warn('[WorkspaceBrowser] Auto-save network capture error:', err)
      return undefined
    }
  }

  onNetRequest(cb: (req: NetworkRequest) => void): () => void {
    this.netListeners.add(cb)
    return () => this.netListeners.delete(cb)
  }
  getNetRequests(scope: 'current' | 'all' = 'current'): NetworkRequest[] {
    if (scope === 'current') {
      if (this.navEpoch <= 0) return []
      return this.netRequests.filter((r) => (this.netEpochById.get(r.id) ?? r.navEpoch) === this.navEpoch)
    }
    return [...this.netRequests]
  }
  getCurrentNavEpoch(): number {
    return this.navEpoch
  }
  clearNetRequests(): void {
    this.netRequests = []
    this.netEpochById.clear()
    this.publishNet({ id: '__clear__', url: '', method: '', pageUrl: '', requestHeaders: {}, resourceType: 'other', startedAt: 0, pending: false })
    if (this.isAutoSaveEnabled()) {
      this.triggerAutoSave()
    }
  }
  async getNetBody(requestId: string, direction: 'request' | 'response'): Promise<string> {
    const req = this.netRequests.find(r => r.id === requestId)
    if (!req) return ''
    if (direction === 'request') return req.requestBody ?? ''
    if (req.responseBody !== undefined) return req.responseBody
    const guest = this.view?.webContents
    if (this.cdpAttached && guest && !guest.isDestroyed()) {
      try {
        const res = await guest.debugger.sendCommand('Network.getResponseBody', { requestId }) as { body?: string; base64Encoded?: boolean }
        const text = res.base64Encoded && res.body
          ? (isTextMime(req.mimeType) ? Buffer.from(res.body, 'base64').toString('utf8') : `[Binary response (${res.body.length} base64 chars, ${req.mimeType || 'unknown'})]`)
          : (res.body ?? '')
        const trimmed = text.slice(0, NET_BODY_MAX)
        req.responseBody = trimmed
        return trimmed
      } catch {
        return ''
      }
    }
    return ''
  }
  async saveNetRequests(format: 'json' | 'har' = 'json'): Promise<{ saved: boolean; path?: string; count?: number }> {
    if (this.window.isDestroyed()) return { saved: false }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const ext = format === 'har' ? 'har' : 'json'
    const res = await dialog.showSaveDialog(this.window, {
      title: 'Save Captured Network Requests',
      defaultPath: `lumas-network-${stamp}.${ext}`,
      filters: format === 'har'
        ? [{ name: 'HTTP Archive (HAR)', extensions: ['har'] }, { name: 'JSON', extensions: ['json'] }]
        : [{ name: 'JSON', extensions: ['json'] }, { name: 'HTTP Archive (HAR)', extensions: ['har'] }],
    })
    if (res.canceled || !res.filePath) return { saved: false }
    const chosenHar = res.filePath.toLowerCase().endsWith('.har') || format === 'har'
    const payload = chosenHar ? buildHarArchive(this.netRequests) : {
      exportedAt: new Date().toISOString(),
      pageUrl: this.address,
      count: this.netRequests.length,
      requests: this.netRequests,
    }
    writeFileSync(res.filePath, JSON.stringify(payload, null, 2), 'utf8')
    return { saved: true, path: res.filePath, count: this.netRequests.length }
  }
  async replayNetRequest(requestId: string): Promise<{ status: number; statusText: string; headers: Record<string, string>; body: string; durationMs: number; error?: string }> {
    const req = this.netRequests.find(r => r.id === requestId)
    if (!req) throw new Error('Request not found.')
    const parsed = new URL(req.url)
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error(`Unsupported protocol for replay: ${parsed.protocol}`)
    }
    const headers: Record<string, string> = {}
    const forbidden = new Set(['host', 'content-length', 'connection', 'accept-encoding', 'origin', 'referer'])
    for (const [k, v] of Object.entries(req.requestHeaders || {})) {
      if (!k.startsWith(':') && !forbidden.has(k.toLowerCase())) {
        headers[k] = v
      }
    }
    const started = Date.now()
    try {
      const canHaveBody = !['GET', 'HEAD'].includes(req.method.toUpperCase())
      const resp = await fetch(req.url, {
        method: req.method,
        headers,
        body: canHaveBody && req.requestBody ? req.requestBody : undefined,
        signal: AbortSignal.timeout(20_000),
      })
      const respHeaders: Record<string, string> = {}
      resp.headers.forEach((v, k) => { respHeaders[k] = v })
      const body = (await resp.text()).slice(0, NET_BODY_MAX)
      return {
        status: resp.status,
        statusText: resp.statusText || httpStatusText(resp.status),
        headers: respHeaders,
        body,
        durationMs: Date.now() - started,
      }
    } catch (err) {
      return {
        status: 0,
        statusText: 'Error',
        headers: {},
        body: '',
        durationMs: Date.now() - started,
        error: err instanceof Error ? err.message : 'Request failed',
      }
    }
  }
  async setElementPicker(active: boolean): Promise<void> {
    const guest = this.view?.webContents
    if (!guest || guest.isDestroyed()) return
    if (!active) {
      await guest.executeJavaScript(`window.__lumasCancelPicker?.()`, false).catch(() => undefined)
      return
    }
    const picked = await guest.executeJavaScript(`(() => new Promise((resolve) => {
      window.__lumasCancelPicker?.();
      const host = document.documentElement || document.body;
      if (!host) { resolve(null); return; }
      const box = document.createElement('div');
      box.id = '__lumas_picker_box__';
      box.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:2px solid #b081f5;background:rgba(176,129,245,0.16);pointer-events:none;z-index:2147483647;border-radius:3px;';
      const tip = document.createElement('div');
      tip.id = '__lumas_picker_tip__';
      tip.style.cssText = 'position:fixed;left:0;top:0;padding:2px 7px;background:#1e1a24;color:#f3ebff;border:1px solid #8a5cd6;border-radius:6px;font:600 11px/1.4 monospace;pointer-events:none;z-index:2147483647;white-space:nowrap;';
      host.appendChild(box);
      host.appendChild(tip);
      const cssEscape = (s) => (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/([^a-zA-Z0-9_-])/g, '\\\\$1');
      const getSelector = (el) => {
        if (el.id) return '#' + cssEscape(el.id);
        const testId = el.getAttribute('data-testid');
        if (testId) return '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
        const parts = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 4) {
          let seg = cur.tagName.toLowerCase();
          if (cur.classList && cur.classList.length > 0 && cur.classList.length <= 2) {
            seg += '.' + Array.from(cur.classList).map(cssEscape).join('.');
          } else if (cur.parentElement) {
            const sibs = Array.from(cur.parentElement.children).filter(c => c.tagName === cur.tagName);
            if (sibs.length > 1) seg += ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')';
          }
          parts.unshift(seg);
          cur = cur.parentElement;
        }
        return parts.join(' > ');
      };
      const cleanup = () => {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('keydown', onKey, true);
        box.remove();
        tip.remove();
        delete window.__lumasCancelPicker;
      };
      const onMove = (e) => {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        if (!el || el === box || el === tip) return;
        const r = el.getBoundingClientRect();
        box.style.left = Math.round(r.left) + 'px';
        box.style.top = Math.round(r.top) + 'px';
        box.style.width = Math.round(r.width) + 'px';
        box.style.height = Math.round(r.height) + 'px';
        const tag = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.classList.length ? '.' + Array.from(el.classList).slice(0, 2).join('.') : '');
        tip.textContent = tag + ' (' + Math.round(r.width) + '×' + Math.round(r.height) + ')';
        tip.style.left = Math.max(4, Math.round(r.left)) + 'px';
        tip.style.top = Math.max(4, Math.round(r.top - 24)) + 'px';
      };
      const onClick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const el = document.elementFromPoint(e.clientX, e.clientY);
        cleanup();
        if (!el) { resolve(null); return; }
        const r = el.getBoundingClientRect();
        const cs = window.getComputedStyle(el);
        resolve({
          tagName: el.tagName.toLowerCase(),
          id: el.id || undefined,
          classes: Array.from(el.classList || []),
          selector: getSelector(el),
          attributes: Array.from(el.attributes || []).slice(0, 30).map(a => ({ name: a.name, value: a.value })),
          text: (el.innerText || el.textContent || '').trim().slice(0, 1000),
          outerHTML: (el.outerHTML || '').slice(0, 4000),
          rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
          styles: {
            display: cs.display,
            position: cs.position,
            color: cs.color,
            backgroundColor: cs.backgroundColor,
            fontSize: cs.fontSize,
            fontFamily: cs.fontFamily,
            padding: cs.padding,
            margin: cs.margin,
          },
        });
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { cleanup(); resolve(null); }
      };
      window.__lumasCancelPicker = () => { cleanup(); resolve(null); };
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKey, true);
    }))()`, true).catch(() => null) as InspectedElementInfo | null
    if (picked && !this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send('lumas:browser:elementPicked', picked)
    }
  }
  private emitNet(req: NetworkRequest) {
    this.netListeners.forEach(cb => { try { cb(req) } catch { /* ignore */ } })
    if (!this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send('lumas:browser:netRequest', req)
    }
  }
  private upsertNet(req: NetworkRequest) {
    const stampedEpoch = req.navEpoch ?? this.netEpochById.get(req.id) ?? (this.navEpoch > 0 ? this.navEpoch : undefined)
    const entry: NetworkRequest = stampedEpoch !== undefined ? { ...req, navEpoch: stampedEpoch } : req
    if (stampedEpoch !== undefined) {
      this.netEpochById.set(entry.id, stampedEpoch)
    }
    const idx = this.netRequests.findIndex(r => r.id === entry.id)
    if (idx >= 0) {
      this.netRequests[idx] = entry
    } else {
      this.netRequests.push(entry)
      if (this.netRequests.length > NET_RING_MAX) {
        const removed = this.netRequests.splice(0, this.netRequests.length - NET_RING_MAX)
        for (const r of removed) this.netEpochById.delete(r.id)
      }
    }
    this.emitNet(entry)
    if (this.isAutoSaveEnabled()) {
      this.triggerAutoSave()
    }
  }
  private publishNet(req: NetworkRequest) { this.emitNet(req) }

  private attachDebuggerNetwork(guest: Electron.WebContents) {
    try {
      if (!guest.debugger.isAttached()) {
        guest.debugger.attach('1.3')
      }
      this.cdpAttached = true
      void guest.debugger.sendCommand('Network.enable', {
        maxResourceBufferSize: 10 * 1024 * 1024,
        maxTotalBufferSize: 50 * 1024 * 1024,
      }).catch(() => {
        this.cdpAttached = false
      })
      guest.debugger.on('detach', () => {
        this.cdpAttached = false
      })
      guest.debugger.on('message', (_event, method, params: Record<string, unknown>) => {
        if (method === 'Network.requestWillBeSent') {
          const reqObj = params.request as { url?: string; method?: string; headers?: Record<string, string>; postData?: string } | undefined
          const url = reqObj?.url || ''
          if (!/^https?:/i.test(url) && !/^wss?:/i.test(url)) return
          const id = String(params.requestId || '')
          const existing = this.netRequests.find(r => r.id === id)
          const docUrl = typeof params.documentURL === 'string' && /^https?:/i.test(params.documentURL)
            ? params.documentURL
            : this.address
          const req: NetworkRequest = {
            id,
            pageUrl: docUrl || this.address,
            navEpoch: existing?.navEpoch ?? this.netEpochById.get(id) ?? this.navEpoch,
            url,
            method: reqObj?.method || 'GET',
            requestHeaders: headersToRecord(reqObj?.headers),
            requestBody: reqObj?.postData ? String(reqObj.postData).slice(0, NET_BODY_MAX) : undefined,
            resourceType: mapCdpResourceType(String(params.type || 'Other')),
            startedAt: Date.now(),
            pending: true,
          }
          this.upsertNet(req)
        } else if (method === 'Network.responseReceived') {
          const id = String(params.requestId || '')
          const idx = this.netRequests.findIndex(r => r.id === id)
          if (idx < 0) return
          const existing = this.netRequests[idx]
          const resp = params.response as { status?: number; statusText?: string; headers?: Record<string, string>; mimeType?: string } | undefined
          if (!resp) return
          this.upsertNet({
            ...existing,
            status: resp.status,
            statusText: resp.statusText || (resp.status ? httpStatusText(resp.status) : ''),
            responseHeaders: headersToRecord(resp.headers),
            mimeType: resp.mimeType,
          })
        } else if (method === 'Network.loadingFinished') {
          const id = String(params.requestId || '')
          const idx = this.netRequests.findIndex(r => r.id === id)
          if (idx < 0) return
          const existing = this.netRequests[idx]
          const encodedDataLength = typeof params.encodedDataLength === 'number' ? params.encodedDataLength : undefined
          const finished: NetworkRequest = {
            ...existing,
            durationMs: Date.now() - existing.startedAt,
            encodedDataLength,
            pending: false,
          }
          this.upsertNet(finished)
          if (
            (finished.resourceType === 'xhr' || finished.resourceType === 'fetch' || finished.resourceType === 'document' || isTextMime(finished.mimeType)) &&
            !guest.isDestroyed()
          ) {
            void guest.debugger.sendCommand('Network.getResponseBody', { requestId: id }).then((res: unknown) => {
              const bodyRes = res as { body?: string; base64Encoded?: boolean }
              if (!bodyRes?.body) return
              const text = bodyRes.base64Encoded
                ? (isTextMime(finished.mimeType) ? Buffer.from(bodyRes.body, 'base64').toString('utf8') : `[Binary (${finished.mimeType || 'data'})]`)
                : bodyRes.body
              const curIdx = this.netRequests.findIndex(r => r.id === id)
              if (curIdx >= 0) {
                this.upsertNet({ ...this.netRequests[curIdx], responseBody: text.slice(0, NET_BODY_MAX) })
              }
            }).catch(() => undefined)
          }
        } else if (method === 'Network.loadingFailed') {
          const id = String(params.requestId || '')
          const idx = this.netRequests.findIndex(r => r.id === id)
          if (idx < 0) return
          const existing = this.netRequests[idx]
          this.upsertNet({
            ...existing,
            durationMs: Date.now() - existing.startedAt,
            pending: false,
            error: String(params.errorText || 'Network error'),
          })
        }
      })
    } catch {
      this.cdpAttached = false
    }
  }

  private hookNetworkCapture(guestSession: Electron.Session) {
    if (this.netEnabled) return
    this.netEnabled = true

    guestSession.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
      if (this.cdpAttached) { callback({}); return }
      const req: NetworkRequest = {
        id: String(details.id),
        pageUrl: this.address,
        url: details.url,
        method: details.method,
        requestHeaders: {},
        requestBody: details.uploadData
          ? details.uploadData
              .filter(d => d.bytes)
              .map(d => {
                try { return new TextDecoder('utf-8', { fatal: false }).decode(d.bytes) } catch { return '' }
              })
              .join('')
              .slice(0, NET_BODY_MAX) || undefined
          : undefined,
        resourceType: mapResourceType(details.resourceType),
        startedAt: Date.now(),
        pending: true,
      }
      this.upsertNet(req)
      callback({})
    })

    guestSession.webRequest.onSendHeaders({ urls: ['*://*/*'] }, (details) => {
      if (this.cdpAttached) return
      const idx = this.netRequests.findIndex(r => r.id === String(details.id))
      if (idx < 0) return
      const existing = this.netRequests[idx]
      const updated: NetworkRequest = { ...existing, requestHeaders: headersToRecord(details.requestHeaders) }
      this.upsertNet(updated)
    })

    guestSession.webRequest.onHeadersReceived({ urls: ['*://*/*'] }, (details, callback) => {
      if (!this.cdpAttached) {
        const idx = this.netRequests.findIndex(r => r.id === String(details.id))
        if (idx >= 0) {
          const existing = this.netRequests[idx]
          const updated: NetworkRequest = {
            ...existing,
            status: details.statusCode,
            statusText: details.statusLine.replace(/^HTTP\/[\d.]+ \d+ ?/, '').trim() || httpStatusText(details.statusCode),
            responseHeaders: headersToRecord(details.responseHeaders as Record<string, string | string[]>),
          }
          this.upsertNet(updated)
        }
      }
      callback({ responseHeaders: details.responseHeaders })
    })

    guestSession.webRequest.onCompleted({ urls: ['*://*/*'] }, (details) => {
      if (this.cdpAttached) return
      const idx = this.netRequests.findIndex(r => r.id === String(details.id))
      if (idx < 0) return
      const existing = this.netRequests[idx]
      const updated: NetworkRequest = {
        ...existing,
        status: details.statusCode,
        durationMs: Date.now() - existing.startedAt,
        pending: false,
        error: details.error && details.error !== 'net::OK' ? details.error : undefined,
      }
      this.upsertNet(updated)
    })

    guestSession.webRequest.onErrorOccurred({ urls: ['*://*/*'] }, (details) => {
      if (this.cdpAttached) return
      const idx = this.netRequests.findIndex(r => r.id === String(details.id))
      if (idx < 0) return
      const existing = this.netRequests[idx]
      const updated: NetworkRequest = {
        ...existing,
        durationMs: Date.now() - existing.startedAt,
        pending: false,
        error: details.error || 'Network error',
      }
      this.upsertNet(updated)
    })
  }
  // ── End Network Inspector ──────────────────────────────────────────────────

  constructor(
    readonly window: BrowserWindow,
    private readonly getSettings?: () => AppSettings | undefined,
  ) {
    window.on('resize', () => this.place())
    // A renderer reload or crash can skip React cleanup.
    window.webContents.on('did-start-navigation', event => {
      if (event.isMainFrame && !event.isSameDocument) this.setViewport(null)
    })
    window.webContents.on('render-process-gone', () => this.setViewport(null))
    window.once('closed', () => this.dispose())
  }

  dispose(): void {
    if (this.autoSaveTimer) {
      clearTimeout(this.autoSaveTimer)
      this.autoSaveTimer = undefined
    }
    this.releaseControlWaiters()
    this.closePopoutWindow(true)
    this.disposeGuest()
  }

  state(): BrowserPageState {
    const history = this.view?.webContents.navigationHistory
    return {
      url: this.address,
      title: this.title,
      loading: this.loading,
      canGoBack: Boolean(history?.canGoBack()),
      canGoForward: Boolean(history?.canGoForward()),
      error: this.error,
      controlMode: this.controlMode,
      poppedOut: Boolean(this.popoutWindow && !this.popoutWindow.isDestroyed()),
      agentNote: this.agentNote,
    }
  }

  getControlMode(): 'idle' | 'agent' | 'user' {
    return this.controlMode
  }

  setControlMode(mode: 'agent' | 'user' | 'idle'): BrowserPageState {
    this.controlMode = mode
    this.agentNote = mode === 'user' ? 'User took control' : mode === 'agent' ? this.agentNote : undefined
    if (mode !== 'user') {
      this.releaseControlWaiters()
    } else {
      void this.hideAgentCursor()
    }
    this.publish()
    return this.state()
  }

  setPopout(open: boolean): BrowserPageState {
    if (open) {
      this.ensurePopoutWindow()
    } else {
      this.closePopoutWindow(false)
    }
    this.publish()
    return this.state()
  }

  private releaseControlWaiters() {
    for (const wake of this.controlWaiters) wake()
    this.controlWaiters.clear()
  }

  private async waitIfUserControlled(signal?: AbortSignal): Promise<void> {
    if (this.controlMode !== 'user') return
    await raceAbortTimeout(
      new Promise<void>((resolve) => {
        if (this.controlMode !== 'user') {
          resolve()
          return
        }
        const wake = () => {
          this.controlWaiters.delete(wake)
          resolve()
        }
        this.controlWaiters.add(wake)
      }),
      USER_CONTROL_WAIT_MS,
      'User still has manual browser control. Click "Hand back to agent" in the browser to resume.',
      signal,
    )
  }

  private async hideAgentCursor(): Promise<void> {
    const guest = this.view?.webContents
    if (!guest || guest.isDestroyed()) return
    await guest.executeJavaScript(`window.__lumasAgentOverlay?.hide?.()`, false).catch(() => undefined)
  }

  private ensurePopoutWindow(): void {
    if (this.window.isDestroyed()) return
    if (this.popoutWindow && !this.popoutWindow.isDestroyed()) {
      this.popoutWindow.show()
      this.place()
      return
    }
    const popout = new BrowserWindow({
      width: 1280,
      height: 846,
      minWidth: 720,
      minHeight: 520,
      title: 'Lumas Agent Browser',
      backgroundColor: '#161615',
      autoHideMenuBar: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    this.popoutWindow = popout
    popout.on('resize', () => this.place())
    popout.webContents.on('will-navigate', (event, targetUrl) => {
      if (!targetUrl.startsWith('lumas-action://')) {
        event.preventDefault()
        return
      }
      event.preventDefault()
      const parsed = new URL(targetUrl)
      const action = parsed.hostname
      if (action === 'back') this.command('back')
      else if (action === 'forward') this.command('forward')
      else if (action === 'reload') this.command(this.loading ? 'stop' : 'reload')
      else if (action === 'take-control') this.setControlMode('user')
      else if (action === 'resume-agent') this.setControlMode('agent')
      else if (action === 'dock') this.setPopout(false)
      else if (action === 'go') {
        const nextAddr = parsed.searchParams.get('u') || ''
        if (nextAddr) {
          try {
            this.navigate(nextAddr)
          } catch {
            // Invalid URL ignored
          }
        }
      }
    })
    popout.webContents.on('before-input-event', (event, key) => {
      if (key.type === 'keyDown' && (key.control || key.meta) && key.key.toLowerCase() === 'l') {
        event.preventDefault()
        void popout.webContents.executeJavaScript(`(() => { const u = document.getElementById('url'); if (u) { u.focus(); u.select(); } })()`, false).catch(() => undefined)
      }
    })
    popout.on('closed', () => {
      if (this.popoutWindow === popout) {
        this.popoutWindow = undefined
      }
      if (this.view && !this.window.isDestroyed()) {
        try {
          popout.contentView.removeChildView(this.view)
        } catch {
          // Already detached
        }
        try {
          this.window.contentView.addChildView(this.view)
        } catch {
          // Already attached
        }
        this.place()
      }
      this.publish()
    })
    void popout.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildPopoutToolbarHtml())}`).then(() => {
      this.syncPopoutToolbar()
    })
    if (this.view) {
      try {
        this.window.contentView.removeChildView(this.view)
      } catch {
        // Not attached
      }
      popout.contentView.addChildView(this.view)
    }
    this.place()
  }

  private closePopoutWindow(disposing: boolean): void {
    const popout = this.popoutWindow
    this.popoutWindow = undefined
    if (!popout || popout.isDestroyed()) return
    if (!disposing && this.view && !this.window.isDestroyed()) {
      try {
        popout.contentView.removeChildView(this.view)
      } catch {
        // Already detached
      }
      try {
        this.window.contentView.addChildView(this.view)
      } catch {
        // Already attached
      }
    }
    popout.destroy()
  }

  private syncPopoutToolbar(): void {
    const popout = this.popoutWindow
    if (!popout || popout.isDestroyed() || popout.webContents.isDestroyed()) return
    void popout.webContents
      .executeJavaScript(`window.__syncBar && window.__syncBar(${JSON.stringify(this.state())})`, false)
      .catch(() => undefined)
  }

  setViewport(bounds: BrowserViewport | null) {
    this.viewport = bounds
    this.place()
  }

  private place() {
    if (!this.view || this.window.isDestroyed()) return
    const popout = this.popoutWindow
    if (popout && !popout.isDestroyed()) {
      const { width, height } = popout.getContentBounds()
      try {
        if (!popout.contentView.children.includes(this.view)) {
          this.window.contentView.removeChildView(this.view)
          popout.contentView.addChildView(this.view)
        }
      } catch {
        // View parent transition handled cleanly
      }
      const viewHeight = Math.max(200, height - POPOUT_TOOLBAR_HEIGHT)
      this.view.setBounds({ x: 0, y: POPOUT_TOOLBAR_HEIGHT, width: Math.max(320, width), height: viewHeight })
      this.view.setVisible(Boolean(this.address))
      return
    }
    try {
      if (!this.window.contentView.children.includes(this.view)) {
        this.window.contentView.addChildView(this.view)
      }
    } catch {
      // View parent transition handled cleanly
    }
    if (!this.viewport || this.error || !this.address) {
      if (!this.window.isDestroyed() && !this.window.isVisible()) {
        this.view.setBounds({ x: 0, y: 0, width: 1280, height: 800 })
        this.view.setVisible(true)
      } else {
        this.view.setVisible(false)
      }
      return
    }
    const factor = this.window.webContents.getZoomFactor()
    const { width, height } = this.window.getContentBounds()
    const x = Math.max(0, Math.round(this.viewport.x * factor))
    const y = Math.max(36, Math.round(this.viewport.y * factor))
    const w = Math.min(width - x, Math.round(this.viewport.width * factor))
    const h = Math.min(height - y, Math.round(this.viewport.height * factor))
    if (w <= 0 || h <= 0) {
      this.view.setVisible(false)
      return
    }
    this.view.setBounds({ x, y, width: w, height: h })
    this.view.setVisible(true)
  }

  private ensureGuestSizeForBackground() {
    if (!this.view || this.viewport || (this.popoutWindow && !this.popoutWindow.isDestroyed())) return
    this.view.setBounds({ x: 0, y: 0, width: 1280, height: 800 })
    this.view.setVisible(!this.window.isDestroyed() && !this.window.isVisible())
  }

  private publish() {
    this.place()
    this.syncPopoutToolbar()
    if (!this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send('lumas:browser:changed', this.state())
    }
  }

  private endLoad() {
    clearTimeout(this.timer)
    this.loading = false
  }

  private fail(message: string) {
    this.endLoad()
    this.error = message
    this.publish()
  }

  private beginLoad(url: string, explicitNavigate = false) {
    this.endLoad()
    const isSameExplicitTarget = !explicitNavigate && this.expectedLoadUrl === url
    if (isSameExplicitTarget) {
      this.expectedLoadUrl = undefined
    } else {
      if (explicitNavigate) this.expectedLoadUrl = url
      this.navEpoch += 1
    }
    this.address = url
    this.error = undefined
    this.title = ''
    this.loading = true
    this.timer = setTimeout(() => {
      this.view?.webContents.stop()
      this.fail('The page took longer than 30 seconds to load.')
    }, LOAD_TIMEOUT_MS)
    this.publish()
  }

  private createGuest() {
    if (this.view && !this.view.webContents.isDestroyed()) return this.view.webContents
    const guestSession = session.fromPartition('lumas-workspace-browser', { cache: false })
    guestSession.setPermissionCheckHandler(() => false)
    guestSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    guestSession.setDisplayMediaRequestHandler((_request, callback) => callback({}))
    guestSession.removeListener('will-download', cancelDownload)
    guestSession.on('will-download', cancelDownload)
    this.hookNetworkCapture(guestSession)
    const view = new WebContentsView({
      webPreferences: {
        session: guestSession,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        devTools: false,
        webviewTag: false,
        disableDialogs: true,
        navigateOnDragDrop: false,
      },
    })
    this.view = view
    view.setBounds({ x: 0, y: 36, width: 1280, height: 800 })
    view.setVisible(false)
    if (!this.window.isDestroyed()) {
      this.window.contentView.addChildView(view)
    }
    const guest = view.webContents
    guest.setWindowOpenHandler(() => ({ action: 'deny' }))
    guest.on('will-prevent-unload', event => event.preventDefault())
    guest.on('will-frame-navigate', event => {
      if (!event.isMainFrame && ['about:blank', 'about:srcdoc'].includes(event.url)) return
      try {
        webAddress(event.url)
      } catch {
        event.preventDefault()
      }
    })
    guest.on('will-redirect', event => {
      try {
        webAddress(event.url)
      } catch {
        event.preventDefault()
      }
    })
    guest.on('did-start-navigation', event => {
      if (event.isMainFrame && !event.isSameDocument) this.beginLoad(event.url)
    })
    guest.on('did-redirect-navigation', (_event, url, _inPage, main) => {
      if (main) {
        this.address = url
        this.publish()
      }
    })
    guest.on('did-navigate-in-page', (_event, url, main) => {
      if (main) {
        this.address = url
        this.publish()
      }
    })
    guest.on('did-stop-loading', () => {
      this.endLoad()
      if (!this.error) {
        this.title = guest.getTitle()
        const url = guest.getURL()
        if (/^https?:/.test(url)) this.address = url
      }
      this.publish()
    })
    guest.on('page-title-updated', (_event, title) => {
      this.title = title.slice(0, 512)
      this.publish()
    })
    guest.on('did-fail-load', (_event, code, description, url, main) => {
      if (main && code !== -3) {
        if (/^https?:/.test(url)) this.address = url
        this.fail('Could not open this page. ' + description)
      }
    })
    guest.on('render-process-gone', () => {
      if (this.view !== view) return
      this.disposeGuest()
      this.fail('The page stopped responding. Reload it to start a fresh browser process.')
    })
    guest.on('unresponsive', () => {
      if (this.view !== view) return
      this.disposeGuest()
      this.fail('The page stopped responding. Reload it to continue.')
    })
    guest.on('before-input-event', (event, key) => {
      if (key.type === 'keyDown' && (key.control || key.meta) && key.key.toLowerCase() === 'l') {
        event.preventDefault()
        if (this.popoutWindow && !this.popoutWindow.isDestroyed()) {
          this.popoutWindow.webContents.focus()
          void this.popoutWindow.webContents
            .executeJavaScript(`(() => { const u = document.getElementById('url'); if (u) { u.focus(); u.select(); } })()`, false)
            .catch(() => undefined)
          return
        }
        this.window.webContents.focus()
        this.window.webContents.send('lumas:browser:focusAddress')
      }
    })
    this.attachDebuggerNetwork(guest)
    return guest
  }

  private disposeGuest() {
    this.endLoad()
    this.cdpAttached = false
    const guest = this.view
    this.view = undefined
    if (!guest) return
    if (this.popoutWindow && !this.popoutWindow.isDestroyed()) {
      try {
        this.popoutWindow.contentView.removeChildView(guest)
      } catch {
        // Already detached
      }
    }
    if (!this.window.isDestroyed()) {
      try {
        this.window.contentView.removeChildView(guest)
      } catch {
        // View may already be detached
      }
    }
    if (!guest.webContents.isDestroyed()) guest.webContents.close({ waitForBeforeUnload: false })
  }

  private assertRuntimeResourcesIntact(): void {
    const runtimeResourcesPak = join(dirname(process.execPath), 'resources.pak')
    if (process.execPath.toLowerCase().includes('\\temp\\') && !existsSync(runtimeResourcesPak)) {
      const msg =
        'Lumas runtime resources (resources.pak) were removed from %TEMP% while running. Restart Lumas (or use the installed app) so browser pages can render.'
      this.fail(msg)
      throw new Error(msg)
    }
  }

  navigate(address: string) {
    this.assertRuntimeResourcesIntact()
    const url = webAddress(address)
    const guest = this.createGuest()
    this.ensureGuestSizeForBackground()
    this.beginLoad(url)
    void guest.loadURL(url).catch((reason: Error & { code?: string }) => {
      if (this.view?.webContents === guest && this.address === url && this.loading && reason.code !== 'ERR_ABORTED') {
        this.fail(reason.message)
      }
    })
  }

  async navigateAndWait(
    address: string,
    signal?: AbortSignal,
    timeoutMs = LOAD_TIMEOUT_MS,
  ): Promise<{ url: string; title: string; summary: string }> {
    await this.waitIfUserControlled(signal)
    this.assertRuntimeResourcesIntact()
    const url = webAddress(address)
    const guest = this.createGuest()
    if (!this.viewport && !this.popoutWindow && !this.window.isDestroyed() && this.window.isVisible()) {
      this.ensurePopoutWindow()
    }
    this.controlMode = 'agent'
    this.agentNote = `Opening ${url}`
    this.ensureGuestSizeForBackground()
    this.beginLoad(url)

    await raceAbortTimeout(
      new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          guest.removeListener('did-stop-loading', onStop)
          guest.removeListener('did-fail-load', onFail)
          guest.removeListener('render-process-gone', onGone)
        }
        const onStop = () => {
          cleanup()
          if (this.error) reject(new Error(this.error))
          else resolve()
        }
        const onFail = (_e: Electron.Event, code: number, desc: string, _url: string, main: boolean) => {
          if (!main || code === -3) return
          cleanup()
          reject(new Error(`Could not open ${url}: ${desc}`))
        }
        const onGone = () => {
          cleanup()
          reject(new Error('Browser page process exited while loading.'))
        }
        guest.on('did-stop-loading', onStop)
        guest.on('did-fail-load', onFail)
        guest.on('render-process-gone', onGone)
        void guest.loadURL(url).catch((err: Error & { code?: string }) => {
          if (err.code === 'ERR_ABORTED') return
          cleanup()
          reject(err)
        })
      }),
      timeoutMs,
      `Timed out loading ${url} after ${Math.round(timeoutMs / 1000)}s.`,
      signal,
    ).catch((err) => {
      if (guest && !guest.isDestroyed() && this.loading) {
        guest.stop()
        this.fail(err instanceof Error ? err.message : 'Navigation aborted')
      }
      throw err
    })

    // Brief settle window for client-rendered SPAs so DOM text & layout are populated cleanly
    await new Promise((r) => setTimeout(r, 250))
    const summary = await this.inspectDom({ maxChars: 2400 }, signal).catch(() => '')
    this.agentNote = 'Loaded page'
    this.publish()
    return {
      url: this.address || guest.getURL(),
      title: this.title || guest.getTitle(),
      summary,
    }
  }

  async inspectDom(opts?: { selector?: string; maxChars?: number }, signal?: AbortSignal): Promise<string> {
    const guest = this.view?.webContents
    if (!guest || guest.isDestroyed() || !this.address) {
      throw new Error('No page is loaded in the browser yet. Call browser_navigate first.')
    }
    this.ensureGuestSizeForBackground()
    const maxChars = Math.max(200, Math.min(opts?.maxChars ?? 6000, 20_000))
    const targetSelector = opts?.selector?.trim() || null

      const viewBounds = this.view?.getBounds();
      const vwFallback = viewBounds && viewBounds.width > 0 ? viewBounds.width : 1280;
      const vhFallback = viewBounds && viewBounds.height > 0 ? viewBounds.height : 800;
      const script = `(() => {
      const root = ${targetSelector ? `document.querySelector(${JSON.stringify(targetSelector)})` : 'document.body || document.documentElement'};
      if (!root) return { error: 'Selector not found: ' + ${JSON.stringify(targetSelector)} };
      const text = (root.innerText || root.textContent || '').replace(/\\s+\\n/g, '\\n').slice(0, ${maxChars});
      const cssEscape = (s) => (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/([^a-zA-Z0-9_-])/g, '\\\\$1');
      const hintSelector = (el) => {
        if (el.id) return '#' + cssEscape(el.id);
        const testId = el.getAttribute('data-testid');
        if (testId) return '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
        const name = el.getAttribute('name');
        if (name) return el.tagName.toLowerCase() + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
        const aria = el.getAttribute('aria-label');
        if (aria) return el.tagName.toLowerCase() + '[aria-label="' + aria.replace(/"/g, '\\\\"') + '"]';
        const parts = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 4) {
          let seg = cur.tagName.toLowerCase();
          if (cur.parentElement) {
            const siblings = Array.from(cur.parentElement.children).filter(c => c.tagName === cur.tagName);
            if (siblings.length > 1) seg += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
          }
          parts.unshift(seg);
          cur = cur.parentElement;
        }
        return parts.join(' > ');
      };
      const items = Array.from(
        root.querySelectorAll('a, button, input, select, textarea, summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], [role="checkbox"], [role="switch"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])'),
      )
        .map(el => {
          const r = el.getBoundingClientRect();
          const st = getComputedStyle(el);
          const visible = r.width > 1 && r.height > 1 && st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
          return { el, r, visible };
        })
        .filter(item => item.visible)
        .slice(0, 80)
        .map(({ el, r }) => {
          const isContentEditable = el.getAttribute('contenteditable') === 'true';
          return {
            tag: el.tagName.toLowerCase(),
            type: el.getAttribute('type') || (isContentEditable ? 'contenteditable' : undefined),
            role: el.getAttribute('role') || undefined,
            text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('value') || '').trim().slice(0, 80),
            href: el.getAttribute('href') || undefined,
            selector: hintSelector(el),
            disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
            rect: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: Math.round(r.width), height: Math.round(r.height) },
          };
        });
      return {
        url: location.href,
        title: document.title,
        canGoBack: history.length > 1,
        viewport: {
          width: window.innerWidth || document.documentElement?.clientWidth || ${vwFallback},
          height: window.innerHeight || document.documentElement?.clientHeight || ${vhFallback},
          scrollY: Math.round(window.scrollY || 0),
          scrollHeight: Math.round(document.documentElement?.scrollHeight || document.body?.scrollHeight || 0),
        },
        text,
        interactiveElements: items,
      };
    })()`

    const data = await raceAbortTimeout(
      guest.executeJavaScript(script, true),
      AGENT_ACTION_TIMEOUT_MS,
      'Timed out inspecting page DOM.',
      signal,
    )
    if (data && typeof data === 'object' && 'error' in data && data.error) {
      throw new Error(String(data.error))
    }
    return JSON.stringify(data, null, 2)
  }

  private lastCursorX = 120
  private lastCursorY = 120

  private isGuestShownLive(): boolean {
    return Boolean(
      this.view?.getVisible() &&
        ((this.popoutWindow && !this.popoutWindow.isDestroyed() && this.popoutWindow.isVisible()) ||
          (!this.window.isDestroyed() && this.window.isVisible())),
    )
  }

  private async glideCursor(
    guest: Electron.WebContents,
    targetX: number,
    targetY: number,
    label: string,
    rect: { left: number; top: number; width: number; height: number } | null,
    pulse: boolean,
  ): Promise<void> {
    const startX = this.lastCursorX
    const startY = this.lastCursorY
    const steps = 4
    for (let i = 1; i <= steps; i++) {
      if (guest.isDestroyed()) return
      const t = i / steps
      const ix = Math.round(startX + (targetX - startX) * t)
      const iy = Math.round(startY + (targetY - startY) * t)
      guest.sendInputEvent({ type: 'mouseMove', x: ix, y: iy })
      if (i < steps) await new Promise((r) => setTimeout(r, 18))
    }
    this.lastCursorX = targetX
    this.lastCursorY = targetY
    await guest
      .executeJavaScript(
        `${AGENT_CURSOR_INSTALL_SCRIPT}; window.__lumasAgentOverlay?.move(${targetX}, ${targetY}, ${JSON.stringify(label)}, ${JSON.stringify(rect)}, ${pulse});`,
        false,
      )
      .catch(() => undefined)
    await new Promise((r) => setTimeout(r, 90))
  }

  private async resolveElementPoint(
    guest: Electron.WebContents,
    selector?: string,
    text?: string,
    signal?: AbortSignal,
  ): Promise<{ x: number; y: number; rect: { left: number; top: number; width: number; height: number }; tag: string; text: string }> {
    const sel = selector?.trim() || ''
    const txt = text?.trim() || ''
    if (!sel && !txt) throw new Error('selector, text, or x/y coordinates are required')
    const found = (await raceAbortTimeout(
      guest.executeJavaScript(
        `(() => {
          let el = ${sel ? `document.querySelector(${JSON.stringify(sel)})` : 'null'};
          if (!el && ${JSON.stringify(txt)}) {
            const q = ${JSON.stringify(txt)}.toLowerCase();
            const candidates = Array.from(document.querySelectorAll('a, button, input, select, textarea, summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], [contenteditable="true"], label, span, div'));
            const score = (node) => {
              const r = node.getBoundingClientRect();
              const s = getComputedStyle(node);
              if (r.width < 1 || r.height < 1 || s.display === 'none' || s.visibility === 'hidden') return 0;
              const label = (node.innerText || node.getAttribute('aria-label') || node.getAttribute('placeholder') || node.getAttribute('title') || node.getAttribute('value') || '').trim().toLowerCase();
              if (!label) return 0;
              if (label === q) return 3;
              if (label.startsWith(q)) return 2;
              if (label.includes(q)) return 1;
              return 0;
            };
            let best = null;
            let bestScore = 0;
            for (const c of candidates) {
              const sc = score(c);
              if (sc > bestScore) { bestScore = sc; best = c; if (sc === 3) break; }
            }
            el = best;
          }
          if (!el) return null;
          el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
          const r = el.getBoundingClientRect();
          return {
            x: Math.round(r.left + Math.max(4, r.width / 2)),
            y: Math.round(r.top + Math.max(4, r.height / 2)),
            rect: { left: r.left, top: r.top, width: r.width, height: r.height },
            tag: el.tagName.toLowerCase(),
            text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().slice(0, 80),
          };
        })()`,
        true,
      ),
      AGENT_ACTION_TIMEOUT_MS,
      'Element lookup timed out',
      signal,
    )) as { x: number; y: number; rect: { left: number; top: number; width: number; height: number }; tag: string; text: string } | null
    if (!found) {
      throw new Error(`Element not found: ${sel || `text="${txt}"`}`)
    }
    return found
  }

  private sendHumanKey(guest: Electron.WebContents, rawKey: string): void {
    const parts = rawKey.split('+').map((p) => p.trim()).filter(Boolean)
    const modifiers: Array<'control' | 'shift' | 'alt' | 'meta'> = []
    let mainKey = parts[parts.length - 1] || 'Enter'
    for (let i = 0; i < parts.length - 1; i++) {
      const m = parts[i].toLowerCase()
      if (m === 'ctrl' || m === 'control') modifiers.push('control')
      else if (m === 'shift') modifiers.push('shift')
      else if (m === 'alt') modifiers.push('alt')
      else if (m === 'meta' || m === 'cmd' || m === 'command' || m === 'win') modifiers.push('meta')
    }
    const keyMap: Record<string, { keyCode: string; charCode?: string }> = {
      enter: { keyCode: 'Return', charCode: '\r' },
      return: { keyCode: 'Return', charCode: '\r' },
      tab: { keyCode: 'Tab' },
      escape: { keyCode: 'Escape' },
      esc: { keyCode: 'Escape' },
      backspace: { keyCode: 'Backspace' },
      delete: { keyCode: 'Delete' },
      del: { keyCode: 'Delete' },
      space: { keyCode: 'Space', charCode: ' ' },
      ' ': { keyCode: 'Space', charCode: ' ' },
      arrowup: { keyCode: 'Up' },
      up: { keyCode: 'Up' },
      arrowdown: { keyCode: 'Down' },
      down: { keyCode: 'Down' },
      arrowleft: { keyCode: 'Left' },
      left: { keyCode: 'Left' },
      arrowright: { keyCode: 'Right' },
      right: { keyCode: 'Right' },
      home: { keyCode: 'Home' },
      end: { keyCode: 'End' },
      pageup: { keyCode: 'PageUp' },
      pagedown: { keyCode: 'PageDown' },
    }
    const mapped = keyMap[mainKey.toLowerCase()]
    const keyCode = mapped ? mapped.keyCode : mainKey.length === 1 ? mainKey.toUpperCase() : mainKey
    guest.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    if (mapped?.charCode) {
      guest.sendInputEvent({ type: 'char', keyCode: mapped.charCode, modifiers })
    } else if (mainKey.length === 1 && modifiers.length === 0) {
      guest.sendInputEvent({ type: 'char', keyCode: mainKey, modifiers })
    }
    guest.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }

  async performAction(options: BrowserControlOptions, signal?: AbortSignal): Promise<string> {
    const guest = this.view?.webContents
    if (!guest || guest.isDestroyed() || !this.address) {
      throw new Error('No page is loaded in the browser yet. Call browser_navigate first.')
    }
    await this.waitIfUserControlled(signal)
    if (!this.viewport && !this.popoutWindow && !this.window.isDestroyed() && this.window.isVisible()) {
      this.ensurePopoutWindow()
    }
    this.controlMode = 'agent'
    this.agentNote = `Running ${options.action}`
    this.publish()
    this.ensureGuestSizeForBackground()

    const syncPageMeta = () => {
      this.title = guest.getTitle()
      const currentUrl = guest.getURL()
      if (/^https?:/.test(currentUrl)) this.address = currentUrl
      this.publish()
    }

    if (options.action === 'back' || options.action === 'forward' || options.action === 'reload') {
      if (options.action === 'back' && guest.navigationHistory.canGoBack()) guest.navigationHistory.goBack()
      else if (options.action === 'forward' && guest.navigationHistory.canGoForward()) guest.navigationHistory.goForward()
      else if (options.action === 'reload') guest.reload()
      await new Promise((r) => setTimeout(r, 600))
      syncPageMeta()
      return JSON.stringify({ ok: true, action: options.action, url: this.address, title: this.title }, null, 2)
    }

    if (options.action === 'wait') {
      const waitMs = Math.max(50, Math.min(options.waitMs ?? 1000, 10_000))
      if (options.selector?.trim() || options.text?.trim()) {
        const deadline = Date.now() + waitMs
        while (Date.now() < deadline) {
          if (signal?.aborted) throw new Error('Aborted')
          const found = await this.resolveElementPoint(guest, options.selector, options.text, signal).catch(() => null)
          if (found) {
            return JSON.stringify({ ok: true, action: 'wait', found: true, selector: options.selector, text: options.text, url: this.address }, null, 2)
          }
          await new Promise((r) => setTimeout(r, 200))
        }
        throw new Error(`Timed out waiting for ${options.selector || options.text}`)
      }
      await raceAbortTimeout(
        new Promise<void>((r) => setTimeout(r, waitMs)),
        waitMs + 1000,
        'Wait timed out',
        signal,
      )
      syncPageMeta()
      return JSON.stringify({ ok: true, action: 'wait', waitedMs: waitMs, url: this.address, title: this.title }, null, 2)
    }

    if (options.action === 'evaluate') {
      const customScript = options.script?.trim()
      if (!customScript) throw new Error('script is required for action="evaluate"')
      const wrapped = `(async () => { ${customScript} })()`
      const result = await raceAbortTimeout(
        guest.executeJavaScript(wrapped, true),
        AGENT_ACTION_TIMEOUT_MS,
        'Custom browser script timed out after 10s.',
        signal,
      )
      syncPageMeta()
      return JSON.stringify({ ok: true, action: 'evaluate', url: this.address, title: this.title, result }, null, 2)
    }

    if (
      options.action === 'click' ||
      options.action === 'click_at' ||
      options.action === 'double_click' ||
      options.action === 'right_click' ||
      options.action === 'hover' ||
      options.action === 'move'
    ) {
      let x = typeof options.x === 'number' ? Math.round(options.x) : undefined
      let y = typeof options.y === 'number' ? Math.round(options.y) : undefined
      let rect: { left: number; top: number; width: number; height: number } | null = null
      let foundText = ''
      if ((x === undefined || y === undefined) && (options.selector?.trim() || options.text?.trim())) {
        const pt = await this.resolveElementPoint(guest, options.selector, options.text, signal)
        x = pt.x
        y = pt.y
        rect = pt.rect
        foundText = pt.text
      }
      if (x === undefined || y === undefined) {
        throw new Error(`selector, text, or x/y coordinates are required for ${options.action}`)
      }
      const label =
        options.action === 'hover' || options.action === 'move'
          ? 'Hover'
          : options.action === 'double_click'
            ? 'Double click'
            : options.action === 'right_click'
              ? 'Right click'
              : 'Click'
      const isClick = options.action !== 'hover' && options.action !== 'move'
      await this.glideCursor(guest, x, y, label, rect, isClick)

      if (isClick) {
        guest.focus()
        const button = options.action === 'right_click' ? 'right' : 'left'
        const clickCount = options.action === 'double_click' ? 2 : 1

        // Always send real Chromium mouse input event (works in both visible and background/test windows)
        guest.sendInputEvent({ type: 'mouseMove', x, y })
        guest.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount })
        await new Promise((r) => setTimeout(r, 40))
        guest.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount })
        if (clickCount === 2) {
          await new Promise((r) => setTimeout(r, 40))
          guest.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount: 2 })
          guest.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount: 2 })
        }

        // Focus target if focusable, but avoid double-firing click when native input event was dispatched
        await guest
          .executeJavaScript(
            `(() => {
              const target = ((${x} !== undefined && ${y} !== undefined) ? document.elementFromPoint(${x}, ${y}) : null) ||
                ${options.selector ? `document.querySelector(${JSON.stringify(options.selector.trim())})` : 'null'};
              if (target && typeof target.focus === 'function' && document.activeElement !== target) {
                target.focus();
              }
            })()`,
            true,
          )
          .catch(() => undefined)
        await new Promise((r) => setTimeout(r, 150))
      }
      syncPageMeta()
      return JSON.stringify({ ok: true, action: options.action, x, y, text: foundText || undefined, url: this.address, title: this.title }, null, 2)
    }

    if (options.action === 'drag') {
      let fromX = typeof options.x === 'number' ? Math.round(options.x) : undefined
      let fromY = typeof options.y === 'number' ? Math.round(options.y) : undefined
      if ((fromX === undefined || fromY === undefined) && (options.selector?.trim() || options.text?.trim())) {
        const pt = await this.resolveElementPoint(guest, options.selector, options.text, signal)
        fromX = pt.x
        fromY = pt.y
      }
      let toX = typeof options.toX === 'number' ? Math.round(options.toX) : undefined
      let toY = typeof options.toY === 'number' ? Math.round(options.toY) : undefined
      if ((toX === undefined || toY === undefined) && options.toSelector?.trim()) {
        const pt = await this.resolveElementPoint(guest, options.toSelector, undefined, signal)
        toX = pt.x
        toY = pt.y
      }
      if (fromX === undefined || fromY === undefined || toX === undefined || toY === undefined) {
        throw new Error('drag requires start (x,y or selector) and end (toX,toY or toSelector)')
      }
      await this.glideCursor(guest, fromX, fromY, 'Drag', null, true)
      guest.focus()
      guest.sendInputEvent({ type: 'mouseDown', x: fromX, y: fromY, button: 'left', clickCount: 1 })
      for (let i = 1; i <= 6; i++) {
        const ix = Math.round(fromX + ((toX - fromX) * i) / 6)
        const iy = Math.round(fromY + ((toY - fromY) * i) / 6)
        guest.sendInputEvent({ type: 'mouseMove', x: ix, y: iy, modifiers: ['leftButtonDown'] })
        await new Promise((r) => setTimeout(r, 25))
      }
      guest.sendInputEvent({ type: 'mouseUp', x: toX, y: toY, button: 'left', clickCount: 1 })
      this.lastCursorX = toX
      this.lastCursorY = toY
      await new Promise((r) => setTimeout(r, 150))
      syncPageMeta()
      return JSON.stringify({ ok: true, action: 'drag', fromX, fromY, toX, toY, url: this.address }, null, 2)
    }

    if (options.action === 'type') {
      const textToType = options.value ?? ''
      if (options.selector?.trim() || options.text?.trim() || (typeof options.x === 'number' && typeof options.y === 'number')) {
        let tx = typeof options.x === 'number' ? Math.round(options.x) : undefined
        let ty = typeof options.y === 'number' ? Math.round(options.y) : undefined
        let rect: { left: number; top: number; width: number; height: number } | null = null
        if (tx === undefined || ty === undefined) {
          const pt = await this.resolveElementPoint(guest, options.selector, options.text, signal)
          tx = pt.x
          ty = pt.y
          rect = pt.rect
        }
        await this.glideCursor(guest, tx, ty, 'Type', rect, true)
        guest.focus()
        guest.sendInputEvent({ type: 'mouseDown', x: tx, y: ty, button: 'left', clickCount: 1 })
        guest.sendInputEvent({ type: 'mouseUp', x: tx, y: ty, button: 'left', clickCount: 1 })
        if (options.selector?.trim()) {
          await guest
            .executeJavaScript(`document.querySelector(${JSON.stringify(options.selector.trim())})?.focus?.()`, true)
            .catch(() => undefined)
        }
        await new Promise((r) => setTimeout(r, 50))
      } else {
        guest.focus()
      }

      if (options.clear !== false) {
        this.sendHumanKey(guest, 'Ctrl+A')
        await new Promise((r) => setTimeout(r, 25))
        this.sendHumanKey(guest, 'Backspace')
        await new Promise((r) => setTimeout(r, 25))
      }

      if (textToType) {
        await guest.insertText(textToType)
        if (options.selector?.trim()) {
          await guest
            .executeJavaScript(
              `(() => {
                const el = document.querySelector(${JSON.stringify(options.selector.trim())});
                if (el && ('value' in el) && el.value !== ${JSON.stringify(textToType)}) {
                  el.value = ${JSON.stringify(textToType)};
                  el.dispatchEvent(new Event('input', { bubbles: true }));
                  el.dispatchEvent(new Event('change', { bubbles: true }));
                }
              })()`,
              true,
            )
            .catch(() => undefined)
        }
      }
      if (options.submit) {
        await new Promise((r) => setTimeout(r, 50))
        this.sendHumanKey(guest, 'Enter')
      }
      await new Promise((r) => setTimeout(r, 150))
      syncPageMeta()
      return JSON.stringify({ ok: true, action: 'type', length: textToType.length, submitted: Boolean(options.submit), url: this.address, title: this.title }, null, 2)
    }

    if (options.action === 'press') {
      const key = options.value || 'Enter'
      if (options.selector?.trim() || options.text?.trim()) {
        const pt = await this.resolveElementPoint(guest, options.selector, options.text, signal)
        await this.glideCursor(guest, pt.x, pt.y, `Key: ${key}`, pt.rect, true)
        if (options.selector?.trim()) {
          await guest
            .executeJavaScript(`document.querySelector(${JSON.stringify(options.selector.trim())})?.focus?.()`, true)
            .catch(() => undefined)
        }
      }
      guest.focus()
      this.sendHumanKey(guest, key)
      await new Promise((r) => setTimeout(r, 150))
      syncPageMeta()
      return JSON.stringify({ ok: true, action: 'press', key, url: this.address, title: this.title }, null, 2)
    }

    if (options.action === 'scroll') {
      const dir = options.direction ?? 'down'
      const amount = Math.max(60, Math.min(options.amount ?? 550, 3000))
      if (options.selector?.trim()) {
        const pt = await this.resolveElementPoint(guest, options.selector, undefined, signal)
        await this.glideCursor(guest, pt.x, pt.y, 'Scroll', pt.rect, false)
      } else if (dir === 'top' || dir === 'bottom') {
        await guest.executeJavaScript(
          dir === 'top' ? 'window.scrollTo({ top: 0, behavior: "smooth" })' : 'window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" })',
          true,
        )
      } else {
        const sx = typeof options.x === 'number' ? Math.round(options.x) : this.lastCursorX
        const sy = typeof options.y === 'number' ? Math.round(options.y) : this.lastCursorY
        const deltaY = dir === 'up' ? amount : dir === 'down' ? -amount : 0
        const deltaX = dir === 'left' ? amount : dir === 'right' ? -amount : 0
        guest.sendInputEvent({ type: 'mouseWheel', x: sx, y: sy, deltaX, deltaY })
        await guest.executeJavaScript(`window.scrollBy(${-deltaX}, ${-deltaY})`, true).catch(() => undefined)
      }
      await new Promise((r) => setTimeout(r, 180))
      syncPageMeta()
      return JSON.stringify({ ok: true, action: 'scroll', direction: dir, url: this.address }, null, 2)
    }

    if (options.action === 'select') {
      const selector = options.selector?.trim()
      if (!selector) throw new Error('selector is required for select')
      const pt = await this.resolveElementPoint(guest, selector, undefined, signal)
      await this.glideCursor(guest, pt.x, pt.y, 'Select', pt.rect, true)
      const val = options.value ?? ''
      const res = await guest.executeJavaScript(
        `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) throw new Error('Element not found');
          el.focus();
          const want = ${JSON.stringify(val)};
          const opt = Array.from(el.options || []).find(o => o.value === want || o.text.trim().toLowerCase() === want.toLowerCase());
          el.value = opt ? opt.value : want;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, action: 'select', value: el.value };
        })()`,
        true,
      )
      await new Promise((r) => setTimeout(r, 120))
      syncPageMeta()
      return JSON.stringify({ ...(typeof res === 'object' && res ? res : { result: res }), url: this.address }, null, 2)
    }

    throw new Error(`Unsupported browser action: ${options.action}`)
  }

  async capture(): Promise<Uint8Array> {
    const view = this.view
    if (!view || !view.getVisible() || this.loading || this.error) {
      throw new Error('Open a page and wait for it to finish loading.')
    }
    return this.captureInternal(view)
  }

  async captureForAgent(signal?: AbortSignal): Promise<{ bytes: Buffer; mimeType: 'image/png' | 'image/jpeg'; url: string; title: string }> {
    const view = this.view
    const guest = view?.webContents
    if (!view || !guest || guest.isDestroyed() || !this.address) {
      throw new Error('No page is loaded in the browser yet. Call browser_navigate first.')
    }
    if (this.error) {
      throw new Error(this.error)
    }

    this.ensureGuestSizeForBackground()

    let image: NativeImage | undefined

    // Primary path: capturePage() with explicit rect works even on hidden windows
    // because Electron renders into a backing surface regardless of visibility.
    const bounds = view.getBounds()
    const captureRect = { x: 0, y: 0, width: Math.max(bounds.width, 1280), height: Math.max(bounds.height, 800) }
    const captured = await raceAbortTimeout(
      guest.capturePage(captureRect),
      5000,
      'The browser screenshot timed out.',
      signal,
    ).catch(() => undefined)
    if (captured && !captured.isEmpty()) {
      image = captured
    }

    // Secondary: try without an explicit rect (visible window path)
    if ((!image || image.isEmpty()) && view.getVisible() && !this.window.isMinimized()) {
      const captured2 = await raceAbortTimeout(
        guest.capturePage(),
        5000,
        'The browser screenshot timed out.',
        signal,
      ).catch(() => undefined)
      if (captured2 && !captured2.isEmpty()) {
        image = captured2
      }
    }

    // Tertiary: CDP Page.captureScreenshot (works even in sandbox via browser protocol)
    if (!image || image.isEmpty()) {
      const wasAttached = guest.debugger.isAttached()
      try {
        if (!wasAttached) guest.debugger.attach('1.3')
        const res = await raceAbortTimeout(
          guest.debugger.sendCommand('Page.captureScreenshot', { format: 'png' }) as Promise<{ data?: string }>,
          6000,
          'The browser screenshot timed out.',
          signal,
        )
        if (res?.data) {
          image = nativeImage.createFromBuffer(Buffer.from(res.data, 'base64'))
        }
      } catch {
        // CDP not available in this context — fall through
      } finally {
        if (!wasAttached && !guest.isDestroyed() && guest.debugger.isAttached()) {
          try {
            guest.debugger.detach()
          } catch {
            // Debugger already detached
          }
        }
      }
    }

    // Last resort: briefly surface the window AND view so the compositor paints a frame
    if ((!image || image.isEmpty()) && !this.window.isDestroyed() && !guest.isDestroyed()) {
      const wasWindowVisible = this.window.isVisible()
      const wasViewVisible = view.getVisible()
      // Ensure the view has a real size before showing
      const b = view.getBounds()
      if (b.width < 1 || b.height < 1) {
        view.setBounds({ x: 0, y: 36, width: 1280, height: 800 })
      }
      view.setVisible(true)
      if (!wasWindowVisible) {
        this.window.showInactive()
      }
      // Wait two animation frames for the compositor to produce a bitmap
      await new Promise<void>((r) => setTimeout(r, 400))
      const lastResort = await raceAbortTimeout(
        guest.capturePage(),
        6000,
        'The browser screenshot timed out.',
        signal,
      ).catch(() => undefined)
      if (!wasWindowVisible && !this.window.isDestroyed()) this.window.hide()
      if (!wasViewVisible) view.setVisible(false)
      if (lastResort && !lastResort.isEmpty()) {
        image = lastResort
      }
    }

    if (view !== this.view || !image || image.isEmpty()) {
      throw new Error('The browser page became unavailable.')
    }
    const { width, height } = image.getSize()
    if (Math.max(width, height) > 1536) {
      image = image.resize(width >= height ? { width: 1536 } : { height: 1536 })
    }
    let mimeType: 'image/png' | 'image/jpeg' = 'image/png'
    let bytes = image.toPNG({ scaleFactor: 1 })
    if (bytes.length > ATTACHMENT_LIMITS.perImage) {
      mimeType = 'image/jpeg'
      bytes = image.toJPEG(85)
    }
    if (!bytes.length || bytes.length > ATTACHMENT_LIMITS.perImage) {
      throw new Error('The captured screenshot exceeds the 5 MiB image limit.')
    }
    return { bytes, mimeType, url: this.address, title: this.title }
  }

  private async captureInternal(view: WebContentsView): Promise<Uint8Array> {
    let image = await raceAbortTimeout(
      view.webContents.capturePage(),
      5000,
      'The screenshot timed out. Reload the page and try again.',
    )
    if (!view.getVisible() || view !== this.view || image.isEmpty()) {
      throw new Error('The browser page became unavailable.')
    }
    const { width, height } = image.getSize()
    if (Math.max(width, height) > 1536) {
      image = image.resize(width >= height ? { width: 1536 } : { height: 1536 })
    }
    const bytes = image.toPNG({ scaleFactor: 1 })
    if (!bytes.length || bytes.length > 12 * 1024 * 1024) {
      throw new Error('The screenshot is too large. Reduce the window size and try again.')
    }
    return bytes
  }

  command(command: BrowserCommand) {
    const guest = this.view?.webContents
    if (command === 'reload' && this.address) {
      if (!guest || this.error) this.navigate(this.address)
      else guest.reload()
    } else if (command === 'stop' && guest && this.loading) {
      guest.stop()
      this.fail('Page load stopped.')
    } else if (command === 'back' && guest?.navigationHistory.canGoBack()) {
      guest.navigationHistory.goBack()
    } else if (command === 'forward' && guest?.navigationHistory.canGoForward()) {
      guest.navigationHistory.goForward()
    }
  }
}

function cancelDownload(event: Electron.Event) {
  event.preventDefault()
}

function headersToRecord(headers: Record<string, string | string[]> | undefined): Record<string, string> {
  if (!headers) return {}
  const result: Record<string, string> = {}
  for (const [key, val] of Object.entries(headers)) {
    result[key.toLowerCase()] = Array.isArray(val) ? val.join(', ') : val
  }
  return result
}

function mapResourceType(type: string): NetworkRequest['resourceType'] {
  switch (type) {
    case 'mainFrame':
    case 'subFrame':
      return 'document'
    case 'xhr': return 'xhr'
    case 'fetch': return 'fetch'
    case 'script': return 'script'
    case 'stylesheet': return 'stylesheet'
    case 'image': return 'image'
    case 'font': return 'font'
    case 'media': return 'media'
    case 'websocket': return 'websocket'
    default: return 'other'
  }
}

function httpStatusText(code: number): string {
  const map: Record<number, string> = {
    200: 'OK', 201: 'Created', 204: 'No Content', 301: 'Moved Permanently',
    302: 'Found', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized',
    403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed',
    429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway',
    503: 'Service Unavailable', 504: 'Gateway Timeout',
  }
  return map[code] ?? ''
}

function mapCdpResourceType(type: string): NetworkRequest['resourceType'] {
  switch (type.toLowerCase()) {
    case 'document': return 'document'
    case 'xhr': return 'xhr'
    case 'fetch': return 'fetch'
    case 'script': return 'script'
    case 'stylesheet': return 'stylesheet'
    case 'image': return 'image'
    case 'font': return 'font'
    case 'media': return 'media'
    case 'websocket': return 'websocket'
    default: return 'other'
  }
}

function isTextMime(mime?: string): boolean {
  if (!mime) return false
  const m = mime.toLowerCase()
  return (
    m.includes('json') ||
    m.includes('text/') ||
    m.includes('xml') ||
    m.includes('javascript') ||
    m.includes('ecmascript') ||
    m.includes('x-www-form-urlencoded') ||
    m.includes('graphql') ||
    m.includes('svg')
  )
}

function buildHarArchive(requests: NetworkRequest[]) {
  return {
    log: {
      version: '1.2',
      creator: { name: 'Lumas Browser Inspector', version: '1.0' },
      entries: requests.map((r) => ({
        startedDateTime: new Date(r.startedAt || Date.now()).toISOString(),
        time: r.durationMs ?? 0,
        request: {
          method: r.method,
          url: r.url,
          httpVersion: 'HTTP/1.1',
          headers: Object.entries(r.requestHeaders || {}).map(([name, value]) => ({ name, value })),
          queryString: (() => {
            try {
              const u = new URL(r.url)
              return Array.from(u.searchParams.entries()).map(([name, value]) => ({ name, value }))
            } catch {
              return []
            }
          })(),
          postData: r.requestBody ? { mimeType: r.requestHeaders?.['content-type'] || 'text/plain', text: r.requestBody } : undefined,
          headersSize: -1,
          bodySize: r.requestBody ? r.requestBody.length : 0,
        },
        response: {
          status: r.status ?? 0,
          statusText: r.statusText ?? '',
          httpVersion: 'HTTP/1.1',
          headers: Object.entries(r.responseHeaders || {}).map(([name, value]) => ({ name, value })),
          content: {
            size: r.encodedDataLength ?? (r.responseBody?.length || 0),
            mimeType: r.mimeType || r.responseHeaders?.['content-type'] || '',
            text: r.responseBody ?? '',
          },
          headersSize: -1,
          bodySize: r.encodedDataLength ?? -1,
        },
        cache: {},
        timings: { send: 0, wait: r.durationMs ?? 0, receive: 0 },
      })),
    },
  }
}
