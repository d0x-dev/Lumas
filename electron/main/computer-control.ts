import { BrowserWindow, desktopCapturer, globalShortcut, screen } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface ScreenCaptureResult {
  bytes: Buffer
  mimeType: string
  width: number
  height: number
}

export interface WindowInfo {
  id: number
  process: string
  title: string
}

export class ComputerControlManager {
  private overlayWindow: BrowserWindow | null = null
  private isControlling = false
  private autoHideTimer: NodeJS.Timeout | null = null

  constructor(
    private readonly getMainWindow: () => BrowserWindow | null,
    private readonly onCancel: () => void,
  ) {}

  private ensureOverlay(): BrowserWindow | null {
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      return this.overlayWindow
    }

    try {
      const primaryDisplay = screen.getPrimaryDisplay()
      const { x, y, width, height } = primaryDisplay.bounds

      const win = new BrowserWindow({
        x,
        y,
        width,
        height,
        transparent: true,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        focusable: false,
        resizable: false,
        hasShadow: false,
        show: false,
        webPreferences: {
          contextIsolation: false,
          nodeIntegration: false,
          sandbox: false,
        },
      })

      win.setIgnoreMouseEvents(true, { forward: true })
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      win.setAlwaysOnTop(true, 'screen-saver')

      const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      width: 100vw;
      height: 100vh;
      overflow: hidden;
      background: transparent;
      user-select: none;
      pointer-events: none;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }
    #banner {
      position: fixed;
      top: 20px;
      left: 50%;
      transform: translateX(-50%) translateY(0);
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 9px 20px;
      background: rgba(14, 16, 22, 0.88);
      backdrop-filter: blur(24px);
      -webkit-backdrop-filter: blur(24px);
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 9999px;
      box-shadow: 0 12px 40px rgba(0, 0, 0, 0.65), 0 0 1px 1px rgba(255, 255, 255, 0.1);
      color: #fff;
      transition: opacity 0.22s ease, transform 0.22s ease;
      z-index: 999999;
    }
    #banner.hidden {
      opacity: 0;
      transform: translateX(-50%) translateY(-35px);
    }
    .pulse-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #10b981;
      box-shadow: 0 0 12px #10b981;
      animation: pulse 1.5s infinite ease-in-out;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(0.8); }
    }
    .banner-title {
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0.15px;
      white-space: nowrap;
    }
    .banner-detail {
      font-size: 12px;
      color: rgba(255, 255, 255, 0.7);
      max-width: 340px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .esc-badge {
      background: rgba(239, 68, 68, 0.2);
      border: 1px solid rgba(239, 68, 68, 0.4);
      color: #fca5a5;
      font-size: 11px;
      font-weight: 600;
      padding: 3px 8px;
      border-radius: 6px;
      letter-spacing: 0.2px;
      white-space: nowrap;
    }
    #lumas-cursor {
      position: fixed;
      top: 0;
      left: 0;
      width: 0;
      height: 0;
      pointer-events: none;
      z-index: 1000000;
      transition: transform 0.14s cubic-bezier(0.18, 0.9, 0.3, 1);
    }
    #lumas-cursor.hidden {
      display: none;
    }
    .cursor-pointer {
      position: absolute;
      top: -2px;
      left: -2px;
      filter: drop-shadow(0 3px 10px rgba(16, 185, 129, 0.75));
    }
    .cursor-badge {
      position: absolute;
      top: 16px;
      left: 16px;
      background: linear-gradient(135deg, #059669, #0d9488);
      color: #ffffff;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.4px;
      padding: 2px 6px;
      border-radius: 4px;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.5);
      border: 1px solid rgba(255, 255, 255, 0.35);
      text-transform: uppercase;
    }
    .click-ripple {
      position: absolute;
      top: -22px;
      left: -22px;
      width: 44px;
      height: 44px;
      border-radius: 50%;
      border: 2px solid #34d399;
      animation: ripple-anim 0.45s ease-out forwards;
      pointer-events: none;
    }
    @keyframes ripple-anim {
      0% { transform: scale(0.2); opacity: 1; border-color: #6ee7b7; }
      100% { transform: scale(2.4); opacity: 0; border-color: #059669; }
    }
  </style>
</head>
<body>
  <div id="banner" class="hidden">
    <div class="pulse-dot"></div>
    <div class="banner-title">Lumas is controlling your computer</div>
    <div id="banner-detail" class="banner-detail"></div>
    <div class="esc-badge">Press Esc to stop</div>
  </div>

  <div id="lumas-cursor" class="hidden">
    <svg class="cursor-pointer" width="28" height="28" viewBox="0 0 28 28" fill="none">
      <path d="M4 2L22 13L13 15L9 24L4 2Z" fill="#10b981" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round" />
    </svg>
    <div class="cursor-badge">Lumas</div>
    <div id="ripples"></div>
  </div>

  <script>
    const banner = document.getElementById('banner');
    const detail = document.getElementById('banner-detail');
    const cursor = document.getElementById('lumas-cursor');
    const ripples = document.getElementById('ripples');

    window.updateState = function(state) {
      if (state.visible) {
        banner.classList.remove('hidden');
        cursor.classList.remove('hidden');
        if (state.detail) detail.textContent = '· ' + state.detail;
        else detail.textContent = '';
      } else {
        banner.classList.add('hidden');
        cursor.classList.add('hidden');
      }

      if (typeof state.x === 'number' && typeof state.y === 'number') {
        cursor.style.transform = 'translate3d(' + state.x + 'px, ' + state.y + 'px, 0)';
      }

      if (state.click) {
        const rip = document.createElement('div');
        rip.className = 'click-ripple';
        ripples.appendChild(rip);
        setTimeout(() => rip.remove(), 500);
      }
    };
  </script>
</body>
</html>`

      win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      this.overlayWindow = win
      return win
    } catch {
      return null
    }
  }

  showOverlay(detail?: string, x?: number, y?: number, click = false): void {
    if (this.autoHideTimer) {
      clearTimeout(this.autoHideTimer)
      this.autoHideTimer = null
    }

    const win = this.ensureOverlay()
    if (!win || win.isDestroyed()) return

    if (!win.isVisible()) {
      win.showInactive()
    }

    if (!this.isControlling) {
      this.isControlling = true
      try {
        globalShortcut.register('Escape', () => {
          this.hideOverlay()
          this.onCancel()
        })
      } catch {}
    }

    const cur = screen.getCursorScreenPoint()
    const safeX = typeof x === 'number' ? x : cur.x
    const safeY = typeof y === 'number' ? y : cur.y
    const safeDetail = (detail || '').replace(/'/g, "\\'")
    const js = `window.updateState && window.updateState({ visible: true, detail: '${safeDetail}', x: ${safeX}, y: ${safeY}, click: ${Boolean(click)} })`

    void win.webContents.executeJavaScript(js).catch(() => {})

    // Auto hide after 8 seconds of inactivity if no new actions arrive
    this.autoHideTimer = setTimeout(() => {
      this.hideOverlay()
    }, 8_000)
  }

  hideOverlay(): void {
    if (this.autoHideTimer) {
      clearTimeout(this.autoHideTimer)
      this.autoHideTimer = null
    }

    if (this.isControlling) {
      this.isControlling = false
      try {
        globalShortcut.unregister('Escape')
      } catch {}
    }

    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      void this.overlayWindow.webContents.executeJavaScript('window.updateState && window.updateState({ visible: false })').catch(() => {})
      setTimeout(() => {
        if (!this.isControlling && this.overlayWindow && !this.overlayWindow.isDestroyed()) {
          this.overlayWindow.hide()
        }
      }, 300)
    }
  }

  async takeScreenshot(): Promise<ScreenCaptureResult> {
    const primaryDisplay = screen.getPrimaryDisplay()
    const { width, height } = primaryDisplay.bounds
    const scaleFactor = primaryDisplay.scaleFactor || 1
    const thumbnailWidth = Math.round(width * scaleFactor)
    const thumbnailHeight = Math.round(height * scaleFactor)

    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: thumbnailWidth, height: thumbnailHeight },
      })

      const source = sources[0]
      if (source && !source.thumbnail.isEmpty()) {
        const img = source.thumbnail
        const bytes = img.toJPEG(85)
        return {
          bytes,
          mimeType: 'image/jpeg',
          width: img.getSize().width || width,
          height: img.getSize().height || height,
        }
      }
    } catch (capturerErr) {
      console.warn('[ComputerControl] desktopCapturer failed, using PowerShell fallback:', capturerErr)
    }

    // High-reliability PowerShell .NET Graphics screenshot fallback
    try {
      const script = `
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $bitmap = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        $graphics.CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)
        $ms = New-Object System.IO.MemoryStream
        $bitmap.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
        $bytes = $ms.ToArray()
        [System.Convert]::ToBase64String($bytes)
      `
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', script], { maxBuffer: 32 * 1024 * 1024 })
      const buf = Buffer.from(stdout.trim(), 'base64')
      if (buf.length > 0) {
        return {
          bytes: buf,
          mimeType: 'image/jpeg',
          width,
          height,
        }
      }
    } catch (psErr) {
      console.warn('[ComputerControl] PowerShell screenshot fallback failed:', psErr)
    }

    throw new Error('No screen display available for desktop capture.')
  }

  async listWindows(): Promise<WindowInfo[]> {
    const psScript = `
      Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } |
      Select-Object Id, ProcessName, MainWindowTitle |
      ConvertTo-Json -Compress
    `
    try {
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', psScript], { timeout: 10_000 })
      const trimmed = stdout.trim()
      if (!trimmed) return []
      const parsed = JSON.parse(trimmed)
      const list = Array.isArray(parsed) ? parsed : [parsed]
      return list.map((item: { Id: number; ProcessName: string; MainWindowTitle: string }) => ({
        id: item.Id,
        process: item.ProcessName,
        title: item.MainWindowTitle,
      }))
    } catch {
      return []
    }
  }

  async focusWindow(titleSubstr: string): Promise<{ ok: boolean; title?: string; process?: string; message: string }> {
    // If Lumas is the active window, minimize or yield it so keystrokes don't type into Lumas!
    const mainWindow = this.getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) {
      mainWindow.minimize()
      await new Promise(r => setTimeout(r, 200))
    }

    const safeTitle = titleSubstr.replace(/['"`$]/g, '')
    const psScript = `
      $title = "${safeTitle}"
      $target = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.MainWindowTitle -like "*$title*" -or $_.ProcessName -like "*$title*") } | Select-Object -First 1
      if ($target) {
        $sig = @'
          [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
          [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
'@
        $type = Add-Type -MemberDefinition $sig -Name "Win32Focus$([guid]::NewGuid().ToString('N'))" -Namespace "Win32" -PassThru
        if ($type::IsIconic($target.MainWindowHandle)) {
          $type::ShowWindowAsync($target.MainWindowHandle, 9)
        } else {
          $type::ShowWindowAsync($target.MainWindowHandle, 5)
        }
        $type::SetForegroundWindow($target.MainWindowHandle)
        @{ ok = $true; process = $target.ProcessName; title = $target.MainWindowTitle; message = "Focused window $($target.MainWindowTitle)" } | ConvertTo-Json -Compress
      } else {
        $ws = New-Object -ComObject WScript.Shell
        $activated = $ws.AppActivate($title)
        @{ ok = $activated; message = if ($activated) { "AppActivate brought $title to foreground" } else { "Window matching '$title' was not found" } } | ConvertTo-Json -Compress
      }
    `

    try {
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', psScript], { timeout: 10_000 })
      const res = JSON.parse(stdout.trim() || '{}')
      return {
        ok: Boolean(res.ok),
        title: res.title,
        process: res.process,
        message: res.message || (res.ok ? `Focused ${titleSubstr}` : `Failed to focus ${titleSubstr}`),
      }
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async launchApp(appTarget: string): Promise<{ ok: boolean; message: string }> {
    const target = /^(?:windows |file )?explorer(?:\.exe)?$|^xplorer$/i.test(appTarget.trim())
      ? 'explorer.exe' : appTarget.trim()
    try {
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Start-Process -FilePath $env:LUMAS_LAUNCH_TARGET -ErrorAction Stop'], {
        env: { ...process.env, LUMAS_LAUNCH_TARGET: target }, windowsHide: true, timeout: 10_000,
      })
      return { ok: true, message: `Launched ${appTarget}` }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  }

  async executePyAutoGui(scriptLines: string[]): Promise<string> {
    const mainWindow = this.getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) {
      mainWindow.minimize()
      await new Promise(r => setTimeout(r, 200))
    }

    const fullScript = [
      'import pyautogui, json, sys',
      'pyautogui.FAILSAFE = False',
      'pyautogui.PAUSE = 0.02',
      ...scriptLines,
    ].join('\n')

    try {
      const { stdout } = await execFileAsync('python', ['-c', fullScript], { timeout: 15_000 })
      return stdout.trim()
    } catch {
      const { stdout } = await execFileAsync('py', ['-c', fullScript], { timeout: 15_000 })
      return stdout.trim()
    }
  }

  dispose(): void {
    this.hideOverlay()
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      this.overlayWindow.destroy()
      this.overlayWindow = null
    }
  }
}
