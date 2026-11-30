// Run with node --test tests/conversation-memory.test.cjs, using the app's SQLite ABI.
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { join, resolve } = require('node:path')
const Module = require('node:module')

if (process.argv[2] !== '--electron-test') {
  require('node:test')('archived conversation recall through the production model request', () => {
    const run = spawnSync(require('electron'), [__filename, '--electron-test'], {
      cwd: resolve(__dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      timeout: 60000,
    })
    assert.equal(run.status, 0, run.stderr || run.error?.message || run.stdout)
  })
} else {
  runChecks().catch(error => { console.error(error); process.exitCode = 1 })
}

async function runChecks() {
  const { outputFiles } = require('esbuild').buildSync({
    stdin: { contents: "export { LumasDatabase } from './electron/main/db'; export { AgentOrchestrator } from './electron/main/orchestrator'", resolveDir: process.cwd() },
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false,
  })
  const compiled = new Module(__filename, module)
  compiled.paths = module.paths
  compiled._compile(outputFiles[0].text, join(__dirname, 'memory-runtime.cjs'))
  const { LumasDatabase, AgentOrchestrator } = compiled.exports
  const db = new LumasDatabase(':memory:')
  try {
    const first = db.createConversation({ title: 'Long chat' }).id
    const other = db.createConversation({ title: 'Separate chat' }).id
    function save(cid, id, content, role = 'user') {
      db.saveMessage({ conversationId: cid, id, content, role, status: 'complete', createdAt: '2026-01-01T00:00:00.000Z' })
    }
    save(first, 'opening', 'Design the calendar')
    save(first, 'second', 'Select the event colour', 'assistant')
    save(first, 'decision', 'Ultramarine was selected for the solstice meeting.')
    save(other, 'foreign', 'Another solstice secret is CROSS_CHAT_CANARY.')
    for (let i = 0; i < 90; i++) save(first, 'f' + i, 'Routine checkpoint ' + i, i % 2 ? 'assistant' : 'user')
    assert.equal(db.memory.recent(first).messages.length, 32)

    const calls = []
    global.fetch = async (_url, init) => {
      const body = JSON.parse(init.body)
      calls.push(body)
      const message = calls.length === 1
        ? { tool_calls: [{ id: 'recall', type: 'function', function: { name: 'recall_conversation', arguments: JSON.stringify({ action: 'read', messageId: 'decision' }) } }] }
        : { content: 'Acknowledged.' }
      return Response.json({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] })
    }
    const provider = db.saveProvider({ name: 'Local test', kind: 'custom', baseUrl: 'http://127.0.0.1:9000/v1', modelId: 'mock', enabled: true })
    const orchestrator = new AgentOrchestrator(db, () => {})
    const input = { conversationId: first, content: 'What colour did we choose for the solstice?', providerId: provider.id, modelId: 'mock', mode: 'chat', intelligence: 'low', attachments: [] }
    await orchestrator.runMessage(input)
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0].tools.map(t => t.function.name), ['recall_conversation'])
    const prompt = JSON.stringify(calls[0].messages)
    assert.match(prompt, /Ultramarine/)
    assert.doesNotMatch(prompt, /CROSS_CHAT_CANARY|Routine checkpoint 22/)
    assert.match(calls[1].messages.find(m => m.role === 'tool').content, /Ultramarine/)

    await assert.rejects(db.memory.lookup(first, { action: 'read', messageId: 'foreign' }), /not found/)
    assert.deepEqual(await db.memory.lookup(first, { action: 'browse', afterId: 'foreign' }), [])
    assert.deepEqual((await db.memory.lookup(first, { action: 'browse' })).map(m => m.id).slice(0, 3), ['opening', 'second', 'decision'])
    assert.equal((await db.memory.lookup(first, { action: 'browse', afterId: 'decision' }))[0].id, 'f0')

    save(first, 'decision', 'The new choice is cerulean.')
    assert.equal((await db.memory.lookup(first, { action: 'search', query: 'cerulean' }))[0].id, 'decision')
    assert.deepEqual(await db.memory.lookup(first, { action: 'search', query: 'ultramarine' }), [])
    save(first, 'large', '🌞'.repeat(6050))
    const head = await db.memory.lookup(first, { action: 'read', messageId: 'large' })
    const tail = await db.memory.lookup(first, { action: 'read', messageId: 'large', offset: head.nextOffset })
    assert.equal(head.text + tail.text, '🌞'.repeat(6050))
    assert.equal(tail.nextOffset, null)

    db.saveMessage({ id: 'tool-record', conversationId: first, role: 'assistant', content: '', createdAt: '2026-01-02', status: 'complete',
      steps: [{ id: 'build', name: 'run_command', label: 'Build', status: 'complete', output: 'Built 62 modules.' }] })
    assert.match(JSON.stringify(await db.memory.lookup(first, { action: 'browse', afterId: 'large' })), /tool-record/)
    const steps = await db.memory.lookup(first, { action: 'read', part: 'steps', messageId: 'tool-record' })
    assert.equal(JSON.parse(steps.text)[0].output, 'Built 62 modules.')

    db.saveSettings({ rememberContext: false })
    await orchestrator.runMessage({ ...input, content: 'Hello' })
    const isolated = calls.at(-1)
    assert.equal(isolated.tools?.length ?? 0, 0)
    assert.deepEqual(isolated.messages.filter(m => m.role !== 'system').map(m => m.content), ['Hello'])
    db.deleteConversation(first)
    assert.deepEqual(await db.memory.lookup(first, { action: 'search', query: 'cerulean' }), [])
    assert.equal((await db.memory.lookup(other, { action: 'search', query: 'solstice' }))[0].id, 'foreign')
  } finally {
    db.close()
  }
}
