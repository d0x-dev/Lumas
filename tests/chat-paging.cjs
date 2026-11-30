// Run after npm run build. Uses Electron's SQLite ABI and a disposable profile.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const root = path.resolve(__dirname, '..')

async function run() {
  if (!process.versions.electron) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumas-chat-page-'))
    try {
      require('esbuild').buildSync({
        stdin: {
          contents: ['db', 'orchestrator', 'ipc', 'protocol', 'speech', 'voice-permission', 'mcp-manager'].map(name =>
            'export * from "./electron/main/' + name + '"').join('\n'),
          resolveDir: root,
        },
        bundle: true, platform: 'node', packages: 'external', format: 'cjs',
        banner: { js: 'module.paths.unshift(' + JSON.stringify(path.join(root, 'node_modules')) + ')' },
        outfile: path.join(temp, 'backend.cjs'),
      })
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      if (process.platform === 'win32' && process.argv.includes('--voice')) {
        for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key]
        env.Path = [path.join(env.SystemRoot, 'System32'), env.SystemRoot].join(path.delimiter)
      }
      const child = require('node:child_process').spawnSync(require('electron'), [__filename, temp, ...process.argv.slice(2)], {
        env, encoding: 'utf8', windowsHide: true, timeout: process.argv.includes('--voice') ? 120_000 : 60_000,
      })
      if (child.error) throw child.error
      assert.equal(child.status, 0, child.stdout + child.stderr)
      assert.equal(fs.readFileSync(path.join(temp, 'result'), 'utf8'), 'passed')
      console.log(process.argv.includes('--voice') ? 'Passed voice call transcription, shared instructions, tools, approvals, captions, interruption and chat isolation.' : 'Passed Electron chat pagination, scroll anchoring and cursor isolation.')
    } finally {
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
    }
    return
  }

  const { app, BrowserWindow, ipcMain } = require('electron')
  const temp = process.argv[2]
  app.setPath('userData', temp)
  app.disableHardwareAcceleration()
  const { LumasDatabase, AgentOrchestrator, McpManager, registerIpcHandlers, registerAppScheme, registerAppProtocolHandler } =
    require(path.join(temp, 'backend.cjs'))
  if (process.argv.includes('--voice')) app.commandLine.appendSwitch('use-fake-device-for-media-stream')
  registerAppScheme()
  await app.whenReady()
  registerAppProtocolHandler(path.join(root, 'out/renderer'))
  const db = new LumasDatabase(':memory:')
  const win = new BrowserWindow({ show: false, width: 1200, height: 800,
    webPreferences: { preload: path.join(root, 'out/preload/index.js'), backgroundThrottling: false },
  })
  let voice
  try {
    db.saveSettings({ profileName: 'Paging test' })
    if (process.argv.includes('--voice')) voice = await require('./voice-ui.cjs').configure(db, temp)
    const foreign = db.createConversation()
    const chat = db.createConversation(voice && { workspacePath: voice.workspacePath })
    if (voice) db.saveConversationSettings(chat.id, { ...chat, expertId: 'calendar-expert' })
    db.renameConversation(foreign.id, 'Foreign test chat')
    db.renameConversation(chat.id, voice ? 'Daily planning' : 'Main test chat')
    const timestamp = '2026-01-01T00:00:00.000Z'
    function save(conversationId, id) {
      db.saveMessage({ conversationId, id, content: id, role: 'user', createdAt: timestamp, status: 'complete' })
    }
    save(foreign.id, 'another-chat')
    if (voice) save(chat.id, 'Plan the afternoon')
    else for (let i = 0; i < 121; i++) save(chat.id, 'message-' + i)
    assert.deepEqual(db.getMessagesPage(chat.id, 'another-chat').messages, [])
    const mcp = voice && new McpManager()
    const agent = new AgentOrchestrator(db, event => win.webContents.send('lumas:chatEvent', event), undefined, mcp, voice && (() => voice.desktop))
    registerIpcHandlers(ipcMain, db, agent, () => win, undefined, undefined, mcp)
    // A chat open or scroll must only use the paged API.
    if (!voice) db.getMessages = () => { throw new Error('Unexpected full transcript read') }
    await win.loadURL('lumas://app/index.html')
    const evaluate = code => win.webContents.executeJavaScript(code)
    async function waitFor(code) {
      const until = Date.now() + 8000
      while (Date.now() < until) {
        if (await evaluate(code)) return
        await delay(30)
      }
      throw new Error('Timed out waiting for ' + code)
    }
    if (process.argv.includes('--voice')) {
      const { speechService, allowVoiceMicrophone } = require(path.join(temp, 'backend.cjs'))
      allowVoiceMicrophone(win.webContents.session, () => win)
      await require('./voice-ui.cjs').verify({ evaluate, waitFor, db, speechService, chat, voice, win })
      fs.writeFileSync(path.join(temp, 'result'), 'passed')
      return
    }
    await waitFor("document.querySelectorAll('.message-row').length === 40")
    assert.equal(await evaluate("document.querySelector('.message-row p').textContent"), 'message-81')
    await evaluate(`(() => {
      const row = document.querySelector('.rail-session button[title="Main test chat"]').parentElement
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 150, clientY: 150 }))
    })()`)
    await waitFor("document.querySelector('.rail-context-menu')")
    await evaluate("[...document.querySelectorAll('.rail-context-menu button')].find(button => button.textContent.includes('Rename')).click()")
    await waitFor("document.querySelector('.rail-rename-dialog input')")
    await evaluate(`(() => {
      const input = document.querySelector('.rail-rename-dialog input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Renamed test chat')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
      document.querySelector('.rail-rename-dialog button[type="submit"]').click()
    })()`)
    await waitFor("document.querySelector('.rail-session button[title=\"Renamed test chat\"]')")
    assert.equal(db.getConversation(chat.id).title, 'Renamed test chat')

    await evaluate(`(() => {
      const row = document.querySelector('.rail-session button[title="Renamed test chat"]').parentElement
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 150, clientY: 150 }))
    })()`)
    await waitFor("document.querySelector('.rail-context-menu')")
    await evaluate("[...document.querySelectorAll('.rail-context-menu button')].find(button => button.textContent.includes('Pin')).click()")
    await waitFor("document.querySelector('.rail-scroll > .rail-group-title button')?.textContent.includes('Pinned')")
    assert.equal(db.listConversations()[0].id, chat.id)

    await evaluate(`(() => {
      const row = document.querySelector('.rail-session button[title="Renamed test chat"]').parentElement
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 150, clientY: 150 }))
    })()`)
    await waitFor("document.querySelector('.rail-context-menu')")
    await evaluate("[...document.querySelectorAll('.rail-context-menu button')].find(button => button.textContent.includes('Branch chat')).click()")
    await waitFor("document.querySelector('.project-heading strong')?.textContent.startsWith('Branch of Renamed test chat')")
    const branchId = await evaluate("window.lumas.getInitialData().then(data => data.activeConversationId)")
    assert.notEqual(branchId, chat.id)
    assert.equal((await evaluate(`window.lumas.getMessagesPage(${JSON.stringify(branchId)}).then(result => result.messages.length)`)), 40)
    await evaluate("document.querySelector('.rail-session button[title=\"Renamed test chat\"]').click()")
    await waitFor("document.querySelectorAll('.message-row').length === 40 && document.querySelector('.message-row p')?.textContent === 'message-81'")
    await evaluate(`(() => {
      const viewport = document.querySelector('.message-scroll')
      viewport.scrollTop = 1
      window.originalRow = viewport.querySelector('.message-row')
      window.originalTop = window.originalRow.getBoundingClientRect().top
    })()`)
    await waitFor("document.querySelectorAll('.message-row').length === 80")
    assert.ok(await evaluate('Math.abs(originalRow.getBoundingClientRect().top - originalTop) < 3'))
    for (const length of [120, 121]) {
      await evaluate("document.querySelector('.message-scroll').scrollTop = 0")
      await waitFor("document.querySelectorAll('.message-row').length === " + length)
    }
    const ids = await evaluate("Array.from(document.querySelectorAll('.message-row p'), el => el.textContent)")
    assert.deepEqual(ids, Array.from({ length: 121 }, (_, i) => 'message-' + i))
    assert.equal(await evaluate("document.querySelector('.history-older') === null"), true)
    const position = await evaluate("document.querySelector('.message-scroll').scrollTop")
    const update = { conversationId: chat.id, id: 'new-reply', role: 'assistant', content: 'New reply',
      createdAt: new Date().toISOString(), status: 'complete' }
    db.saveMessage(update)
    win.webContents.send('lumas:chatEvent', { type: 'message', message: update })
    await waitFor("document.querySelectorAll('.message-row').length === 122")
    assert.ok(Math.abs(await evaluate("document.querySelector('.message-scroll').scrollTop") - position) < 3)
    await win.webContents.reload()
    await waitFor("document.querySelectorAll('.message-row').length === 40")
    assert.equal(await evaluate("document.querySelector('.message-row p').textContent"), 'message-82')
    for (let i = 0; i < 82; i++) {
      const next = { ...update, id: 'live-' + i, content: 'live-' + i, createdAt: new Date().toISOString() }
      db.saveMessage(next)
      win.webContents.send('lumas:chatEvent', { type: 'message', message: next })
    }
    await waitFor("[...document.querySelectorAll('.message-row')].at(-1)?.textContent.includes('live-81') && document.querySelectorAll('.message-row').length <= 80")
    assert.equal(await evaluate("Boolean(document.querySelector('.history-older'))"), true)
    fs.writeFileSync(path.join(temp, 'result'), 'passed')
  } finally {
    voice?.close()
    win.destroy()
    db.close()
    app.quit()
  }
}

run().catch(error => {
  console.error(error)
  if (process.versions.electron) require('electron').app.exit(1)
  else process.exitCode = 1
})
