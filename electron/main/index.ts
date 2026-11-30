import { allowVoiceMicrophone } from './voice-permission'
import { ComputerControlManager } from './computer-control'
import { BrowserWindow, Menu, Notification, app, dialog, ipcMain, nativeTheme, session, shell } from 'electron'

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

process.on('uncaughtException', (err: unknown) => {
  const errCode = (err as { code?: string })?.code
  const errMsg = (err as Error)?.message || String(err)
  if (errCode === 'EPIPE' || errMsg.includes('EPIPE')) {
    console.warn('[Lumas] Suppressed EPIPE socket write error in main process:', errMsg)
    return
  }
  console.error('[Lumas] Uncaught exception:', err)
})
import { existsSync } from 'node:fs'
import type { Server } from 'node:http'
import { join } from 'node:path'
import { LumasDatabase } from './db'
import { startBridgeServer } from './bridge-server.mjs'
import { emitChatEventToWindow, registerIpcHandlers } from './ipc'
import { McpManager } from './mcp-manager'
import { McpOAuth } from './mcp-oauth'
import { AgentOrchestrator } from './orchestrator'
import { APP_ORIGIN, registerAppProtocolHandler, registerAppScheme } from './protocol'
import { stopAllBackgroundCommands } from './shell-runner'
import { detectAndSyncLocalProviders } from './providers/adapters'
import { AppUpdater } from './updater'
import { WorkspaceBrowser } from './workspace-browser'

let mainWindow: BrowserWindow | null = null
let database: LumasDatabase | null = null
let bridgeServer: Server | undefined
let activeOrchestrator: AgentOrchestrator | null = null
let activeBrowser: WorkspaceBrowser | undefined
let activeComputerControl: ComputerControlManager | undefined
let activeUpdater: AppUpdater | null = null
let stopVoiceCall: (() => void) | undefined
const mcpManager = new McpManager(config => {
  if (!database) throw new Error('The Lumas database is closed.')
  return database.resolveMcpCredentials(config)
}, new McpOAuth({
  read: (id, url) => database?.readMcpOAuth(id, url),
  write: (id, url, record) => {
    if (!database) throw new Error('The Lumas database is closed.')
    database.writeMcpOAuth(id, url, record)
  },
  openBrowser: url => shell.openExternal(url),
}))

function cleanupBeforeQuit(): void {
  activeUpdater?.dispose()
  activeUpdater = null
  mcpManager.disposeAll()
  activeOrchestrator?.preserveInterruptedTurns()
  activeOrchestrator?.pluginAccounts.cancelConnect()
  activeOrchestrator?.cancelAll()
  activeOrchestrator = null
  activeComputerControl?.dispose()
  activeComputerControl = undefined
  activeBrowser?.dispose()
  activeBrowser = undefined
  stopVoiceCall?.()
  stopAllBackgroundCommands()
  bridgeServer?.closeAllConnections()
  bridgeServer?.close()
  bridgeServer = undefined
  database?.close()
  database = null
}

if (process.platform === 'win32') {
  app.disableHardwareAcceleration()
}
registerAppScheme()

function resolvePreloadPath(): string {
  const mjs = join(__dirname, '../preload/index.mjs')
  if (existsSync(mjs)) return mjs
  return join(__dirname, '../preload/index.js')
}

function resolveAppIconPath(): string | undefined {
  for (const candidate of [
    join(app.getAppPath(), 'build/icon.ico'),
    join(__dirname, '../../build/icon.ico'),
    join(process.resourcesPath, 'icon.ico'),
  ]) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

function isAllowedNavigation(targetUrl: string): boolean {
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    try {
      return new URL(targetUrl).origin === new URL(devUrl).origin
    } catch {
      return false
    }
  }
  return targetUrl.startsWith(`${APP_ORIGIN}/`) || targetUrl.startsWith('file://')
}

function windowColors() {
  return nativeTheme.shouldUseDarkColors
    ? { background: '#1d1d1d', overlay: { color: '#161616', symbolColor: '#a7a7a7', height: 36 } }
    : { background: '#fafaf9', overlay: { color: '#f1f1ef', symbolColor: '#474744', height: 36 } }
}

function createMainWindow(orchestrator: AgentOrchestrator): BrowserWindow {
  const colors = windowColors()
  const icon = resolveAppIconPath()
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: 'Lumas',
    ...(icon ? { icon } : {}),
    backgroundColor: colors.background,
    autoHideMenuBar: true,
    ...(process.platform === 'win32' ? {
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: colors.overlay,
    } : {}),
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  })
  win.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable) return
    Menu.buildFromTemplate([
      { role: 'cut', enabled: params.editFlags.canCut },
      { role: 'copy', enabled: params.editFlags.canCopy },
      { role: 'paste', enabled: params.editFlags.canPaste },
      { type: 'separator' },
      { role: 'selectAll', enabled: params.editFlags.canSelectAll },
    ]).popup({ window: win })
  })

  let fallbackShowTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    fallbackShowTimer = undefined
    if (!win.isDestroyed() && !win.isVisible()) {
      win.show()
    }
  }, 2500)

  win.once('ready-to-show', () => {
    if (fallbackShowTimer) {
      clearTimeout(fallbackShowTimer)
      fallbackShowTimer = undefined
    }
    if (!win.isDestroyed()) {
      win.show()
    }
  })

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`Renderer failed to load (${errorCode}): ${errorDescription} [${validatedURL}]`)
  })
  let lastRecovery = 0
  win.webContents.on('render-process-gone', (_event, details) => {
    stopVoiceCall?.()
    orchestrator.cancelAll()
    if (details.reason === 'clean-exit' || win.isDestroyed()) return
    if (Date.now() - lastRecovery > 60_000) {
      lastRecovery = Date.now()
      win.webContents.reload()
      return
    }
    void dialog.showMessageBox(win, { type: 'error', message: 'The workspace closed unexpectedly.',
      detail: 'Your saved conversations are available when you reopen it.', buttons: ['Reopen workspace', 'Close'], cancelId: 1,
    }).then(({ response }) => { if (!win.isDestroyed()) { if (response === 0) win.webContents.reload(); else win.close() } })
  })
  win.webContents.on('did-start-navigation', (_event, url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace && isAllowedNavigation(url)) {
      stopVoiceCall?.()
      orchestrator.cancelAll()
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url)) {
      event.preventDefault()
      if (url.startsWith('https://') || url.startsWith('http://')) {
        void shell.openExternal(url)
      }
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadURL(`${APP_ORIGIN}/index.html`)
  }

  win.on('closed', () => {
    stopVoiceCall?.()
    if (fallbackShowTimer) {
      clearTimeout(fallbackShowTimer)
      fallbackShowTimer = undefined
    }
    if (mainWindow === win) mainWindow = null
  })

  return win
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    if (process.platform === 'win32') app.setAppUserModelId('com.lumas.desktop')
    try {
      bridgeServer = await startBridgeServer()
    } catch (error) {
      console.error(`Lumas local bridge could not start: ${error instanceof Error ? error.message : 'Unknown error'}`)
    }
    registerAppProtocolHandler(join(__dirname, '../renderer'))
    allowVoiceMicrophone(session.defaultSession, () => mainWindow, process.env.ELECTRON_RENDERER_URL)
    const dbPath = join(app.getPath('userData'), 'lumas.db')
    database = new LumasDatabase(dbPath)
    database.markInterruptedOnStartup()
    const reconciled = database.reconcileBackgroundTasks()
    if (reconciled > 0) {
      console.log(`[Lumas] Reconciled ${reconciled} background task(s) killed on previous quit.`)
    }
    nativeTheme.themeSource = database.getSettings().theme
    nativeTheme.on('updated', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      const colors = windowColors()
      mainWindow.setBackgroundColor(colors.background)
      if (process.platform === 'win32') mainWindow.setTitleBarOverlay(colors.overlay)
    })
    const getSharedBrowser = (): WorkspaceBrowser | undefined => {
      if (!mainWindow || mainWindow.isDestroyed()) return undefined
      if (activeBrowser?.window !== mainWindow) {
        activeBrowser?.dispose()
        activeBrowser = new WorkspaceBrowser(mainWindow, () => database?.getSettings())
      }
      return activeBrowser
    }

    const getSharedComputerControl = (): ComputerControlManager | undefined => {
      if (!activeComputerControl) {
        activeComputerControl = new ComputerControlManager(
          () => mainWindow,
          () => {
            stopVoiceCall?.()
            activeOrchestrator?.cancelAll()
          },
        )
      }
      return activeComputerControl
    }
    activeComputerControl = getSharedComputerControl()

    const orchestrator = new AgentOrchestrator(database, (event) => {
      emitChatEventToWindow(() => mainWindow, event)
      if (event.type === 'message' && event.message.role === 'assistant' && event.message.status === 'complete' &&
          mainWindow && !mainWindow.isFocused() && database?.getSettings().notifications && Notification.isSupported()) {
        const notification = new Notification({ title: 'Lumas', body: 'Your response is ready.' })
        notification.on('click', () => {
          if (mainWindow?.isMinimized()) mainWindow.restore()
          mainWindow?.show()
          mainWindow?.focus()
        })
        notification.show()
      }
    }, getSharedBrowser, mcpManager, getSharedComputerControl)
    activeOrchestrator = orchestrator

    const updater = new AppUpdater({
      onStateChange: (state) => {
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
          mainWindow.webContents.send('lumas:updateState', state)
        }
      },
      isAutoEnabled: () => database?.getSettings().autoCheckUpdates !== false,
      onBeforeQuit: cleanupBeforeQuit,
    })
    activeUpdater = updater

    stopVoiceCall = registerIpcHandlers(
      ipcMain,
      database,
      orchestrator,
      () => mainWindow,
      theme => { nativeTheme.themeSource = theme },
      getSharedBrowser,
      mcpManager,
      updater,
    )
    mainWindow = createMainWindow(orchestrator)
    updater.start()
    void detectAndSyncLocalProviders(database).catch((error) => {
      console.error(`Local provider auto-detect skipped: ${error instanceof Error ? error.message : 'Unknown error'}`)
    })

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow(orchestrator)
      }
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  app.on('before-quit', () => {
    cleanupBeforeQuit()
  })
}
