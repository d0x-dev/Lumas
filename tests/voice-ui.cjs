const assert = require('node:assert/strict')
const { writeFileSync, mkdirSync } = require('node:fs')
const { createServer } = require('node:http')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const firstChunk = '**BitChord**. '
const responseTail = 'Let me tell you about the meetings that are on your calendar for tomorrow morning.'
const response = firstChunk + responseTail
const command = 'cd & ping -n 3 127.0.0.1 >nul'
const toolName = 'mcp__calendar__list_meetings'

exports.configure = async function configure(db, workspacePath) {
  const requests = []
  const mcpCalls = []
  const launches = []
  let releaseStream
  const streamGate = new Promise(resolve => { releaseStream = resolve })
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    let payload
    if (req.url === '/mcp') {
      let result
      switch (body.method) {
        case 'initialize':
          result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'Calendar', version: '1' } }
          break
        case 'notifications/initialized':
          res.writeHead(202).end()
          return
        case 'tools/list':
          result = { tools: [{ name: 'list_meetings', description: 'List calendar meetings', inputSchema: { type: 'object', properties: {} } }] }
          break
        case 'tools/call':
          mcpCalls.push(body.params)
          result = { content: [{ type: 'text', text: 'Calendar fixture meeting at noon.' }] }
          break
        default:
          res.writeHead(404).end()
          return
      }
      payload = { jsonrpc: '2.0', id: body.id, result }
    } else if (req.url === '/v1/chat/completions') {
      requests.push(body)
      const last = body.messages.at(-1)
      let message
      if (/What should I bring/.test(last.content) && last.role === 'user') {
        message = { content: 'Bring your notebook.' }
      } else if (/wait a minute/i.test(last.content) && last.role === 'user') {
        message = { content: 'Of course.' }
      } else if (last.role === 'tool') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        const frame = content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n'
        res.write(frame(firstChunk))
        await streamGate
        res.end(frame(responseTail) + 'data: [DONE]\n\n')
        return
      } else {
        message = { tool_calls: [
          { id: 'command', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ shell: 'cmd', command }) } },
          { id: 'calendar', type: 'function', function: { name: toolName, arguments: '{}' } },
          { id: 'desktop', type: 'function', function: { name: 'computer_control', arguments: JSON.stringify({ action: 'launch_app', app: 'explorer' }) } },
        ] }
      }
      payload = { choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }
    } else {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload))
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port
  const provider = db.saveProvider({ kind: 'custom', name: 'Voice test model', modelId: 'mock', baseUrl: url + '/v1', enabled: true })
  writeFileSync(join(workspacePath, 'AGENTS.md'), 'Project instruction voice test marker.')
  db.saveExpert({ id: 'calendar-expert', name: 'Calendar expert', category: 'custom', systemPrompt: 'Selected expert voice test marker.' })
  db.saveSettings({
    defaultProviderId: provider.id, defaultModelId: 'mock', defaultMode: 'agent', defaultIntelligence: 'low', workspacePath,
    globalInstructions: 'Global instruction voice test marker.',
    activeExpertId: 'calendar-expert',
    customSkills: [{ id: 'voice-skill', name: 'Calendar instructions', instructions: 'Enabled skill voice test marker.', enabled: true }],
    mcpServers: [{ id: 'voice-calendar', name: 'Calendar', transport: 'http', url: url + '/mcp', enabled: true }],
  })
  // Exercise desktop dispatch without opening windows on the developer's desktop.
  const desktop = {
    showOverlay() {},
    hideOverlay() {},
    async launchApp(target) {
      launches.push(target)
      return { ok: true, message: 'Fixture accepted desktop launch.' }
    },
  }
  return { requests, mcpCalls, launches, desktop, workspacePath, releaseStream,
    close() { releaseStream(); server.close() } }
}

exports.verify = async function verifyVoice({ evaluate, waitFor, db, speechService, chat, voice, win }) {
  const previous = db.getMessagesPage(chat.id)
  const conversationIds = db.listConversations().map(c => c.id)
  const first = 'Open the calendar and show my meetings for tomorrow.'
  const second = 'Wait a minute.'
  const samples = await Promise.all([first, second].map(text => speechService.synthesize(text)))
  const synthesisInputs = []
  const synthesize = speechService.synthesize.bind(speechService)
  speechService.synthesize = text => { synthesisInputs.push(text); return synthesize(text) }
  assert.ok(samples[0].marks.length > 3)
  await waitFor("document.querySelectorAll('.message-row').length === 1")
  await evaluate(`(async () => {
    const device = await navigator.mediaDevices.getUserMedia({audio:true})
    device.getTracks().forEach(track=>track.stop())
    window.testInput = new AudioContext({sampleRate:16000})
    const mic = testInput.createMediaStreamDestination()
    window.voiceTestTrack = mic.stream.getAudioTracks()[0]
    navigator.mediaDevices.getUserMedia = async () => mic.stream
    window.feed = async data => {
      await testInput.resume()
      const source = testInput.createBufferSource()
      source.buffer = await testInput.decodeAudioData(Uint8Array.from(atob(data), c=>c.charCodeAt(0)).buffer)
      source.connect(mic)
      source.start()
    }
    document.querySelector('[aria-label="Open voice chat"]').click()
  })()`)
  const state = "document.querySelector('.voice-status strong')?.textContent"
  await waitFor(state + " === 'Listening'")
  const clickButton = label => evaluate('document.querySelector(' + JSON.stringify('[aria-label="' + label + '"]') + ').click()')
  await clickButton('Mute microphone')
  await waitFor(state + " === 'Microphone muted' && !window.voiceTestTrack.enabled")
  await clickButton('Unmute microphone')
  await waitFor(state + " === 'Listening' && window.voiceTestTrack.enabled")
  await clickButton('Mute speaker')
  await clickButton('Unmute speaker')
  await clickButton('Voice settings')
  await waitFor("Boolean(document.querySelector('.voice-settings-menu select'))")
  await clickButton('Voice settings')
  await clickButton('Collapse voice captions')
  await waitFor("!document.querySelector('.voice-captions')")
  await clickButton('Expand voice captions')
  await evaluate('feed(' + JSON.stringify(samples[0].audio) + ')')
  async function until(code) {
    for (let i=0; i<320; i++) { if (await evaluate(code)) return; await delay(100) }
    throw Error('Voice call stalled at ' + code + '\n' + await evaluate("document.querySelector('.chat-column')?.innerText"))
  }
  const approval = "document.querySelector('.voice-approval pre')?.textContent"
  await until(approval + ' === ' + JSON.stringify(command))
  const row = '.message-scroll .message-row'
  const target = row + ' .inline-step-target'
  await until('document.querySelector(' + JSON.stringify(target) + ')?.textContent === ' + JSON.stringify(command))
  assert.equal(voice.requests.length, 1)
  assert.equal(voice.mcpCalls.length, 0)
  const approve = () => evaluate('document.querySelector(\'.voice-approval [aria-label="Approve action"]\').click()')
  await approve()
  await until('document.querySelector(' + JSON.stringify(row + ' .status-running .inline-step-output') +
    ')?.textContent?.toLowerCase().includes(' + JSON.stringify(voice.workspacePath.toLowerCase()) + ')')
  await until(approval + "?.includes(" + JSON.stringify(toolName) + ")")
  assert.equal(voice.mcpCalls.length, 0)
  await approve()
  const renderedBold = 'Array.from(document.querySelectorAll(' + JSON.stringify(row + ' strong') + ")).some(el => el.textContent === 'BitChord')"
  await until(renderedBold)
  await until("document.querySelector('.voice-markdown strong')?.textContent === 'BitChord'")
  assert.equal(synthesisInputs[0], 'BitChord.')
  assert.equal(voice.requests.length, 2)
  voice.releaseStream()
  // Catch the second audio sentence before it finishes, with the call microphone still live.
  await until("document.querySelector('.voice-captions section:nth-child(2)')?.textContent.includes('Let me')")
  await evaluate('feed(' + JSON.stringify(samples[1].audio) + ')')
  await until("document.querySelectorAll('.voice-captions section').length === 4 && " + state + " === 'Listening'")
  assert.equal(voice.requests.length, 3)
  const [firstRequest, afterTools, interrupted] = voice.requests
  const prompt = firstRequest.messages.map(message => message.content).join('\n')
  for (const marker of ['DxV Studio', 'Darkboy', 'Project instruction voice test marker.', 'Enabled skill voice test marker.', 'Global instruction voice test marker.', 'Selected expert voice test marker.']) {
    assert.ok(prompt.includes(marker), 'Missing from voice model request: ' + marker)
  }
  assert.doesNotMatch(prompt, /another-chat|Plan the afternoon/)
  const tools = firstRequest.tools.map(tool => tool.function.name)
  for (const name of ['computer_control', 'run_command', toolName]) assert.ok(tools.includes(name), name)
  assert.match(firstRequest.messages.at(-1).content, /calendar.*meetings.*tomorrow/i)
  assert.deepEqual(voice.mcpCalls.map(call => call.name), ['list_meetings'])
  assert.deepEqual(voice.launches, ['explorer'])
  const terminal = JSON.parse(afterTools.messages.find(message => message.tool_call_id === 'command').content)
  assert.equal(terminal.exitCode, 0)
  assert.equal(terminal.stdout.trim().toLowerCase(), voice.workspacePath.toLowerCase())
  assert.match(afterTools.messages.find(message => message.tool_call_id === 'calendar').content, /Calendar fixture meeting at noon/)
  assert.match(afterTools.messages.find(message => message.tool_call_id === 'desktop').content, /Fixture accepted desktop launch/)
  assert.match(interrupted.messages.at(-1).content, /wait a minute/i)
  const heard = interrupted.messages.filter(message => message.role === 'assistant' && message.content).at(-1)?.content
  const heardWords = heard?.replaceAll('**', '')
  assert.ok(heardWords && heardWords.length < response.replaceAll('**', '').length && response.replaceAll('**', '').startsWith(heardWords))
  assert.doesNotMatch(await evaluate("document.querySelector('.message-scroll').innerText"), /open the calendar|wait a minute/i)
  assert.deepEqual(db.listConversations().map(c=>c.id), conversationIds)
  assert.deepEqual(db.getMessagesPage(chat.id), previous)
  // The regular composer must remain usable, including submitting a separate typed turn.
  const composer = "[aria-label='Message composer']"
  await evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(composer)})
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'What should I bring?')
    input.dispatchEvent(new Event('input', {bubbles:true}))
  })()`)
  assert.ok(await evaluate('document.activeElement.matches(' + JSON.stringify(composer) + ')'))
  await evaluate('document.querySelector(' + JSON.stringify(composer) + ').dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true}))')
  await until("document.querySelector('.message-scroll')?.innerText.includes('Bring your notebook.')")
  assert.equal(voice.requests.length, 4)
  const typedPrompt = voice.requests.at(-1).messages.map(message => message.content).join('\n')
  assert.match(typedPrompt, /Plan the afternoon/)
  assert.doesNotMatch(typedPrompt, /Wait a minute|meetings for tomorrow/i)
  assert.equal(await evaluate("document.querySelectorAll('.voice-captions section').length"), 4)
  for (const [width, height] of [[840,760],[1200,800]]) {
    win.setContentSize(width, height)
    await until('window.innerWidth === ' + width)
    const layout = await evaluate(`(() => {
      const dock = document.querySelector('.composer-area .voice-panel')
      const composer = document.querySelector('.composer')
      if (!dock || !composer) return null
      const panel = dock.getBoundingClientRect(), box = composer.getBoundingClientRect()
      const buttons = [...dock.querySelectorAll('button')].filter(button=>button.offsetWidth)
      return { width: innerWidth, left: panel.left, right: panel.right, bottom: panel.bottom,
        composerTop: box.top, composerBottom: box.bottom, height: innerHeight,
        controlsOnscreen: buttons.every(button => {
          const r = button.getBoundingClientRect()
          return r.left >= panel.left - 1 && r.right <= panel.right + 1 && r.top >= 0 && r.bottom <= innerHeight
        }) }
    })()`)
    assert.ok(layout && layout.left >= 0 && layout.right <= width && layout.bottom <= layout.composerTop + 1.5 &&
      layout.composerBottom <= layout.height + 1 && layout.controlsOnscreen, JSON.stringify(layout))
  }
  if (process.argv.includes('--capture-voice')) {
    const directory = join(__dirname, '..', 'scratch')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'voice-dock.png'), (await win.webContents.capturePage()).toPNG())
  }
  await evaluate("document.querySelector('[aria-label=\"End voice call\"]').click()")
  await waitFor("!document.querySelector('.voice-panel')")
  assert.doesNotMatch(JSON.stringify(db.getMessagesPage(chat.id)), /BitChord|Wait a minute|meetings for tomorrow/i)
  console.log('Verified voice using', samples[0].voice)
}
