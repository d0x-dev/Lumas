const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')

if (!process.versions.electron) {
  require('node:test')('persistent chat actions under Electron', () => {
    const run = spawnSync(require('electron'), [__filename], {
      cwd: require('node:path').resolve(__dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      timeout: 30000,
      windowsHide: true,
    })
    assert.equal(run.status, 0, run.stderr || run.error?.message || run.stdout)
  })
} else {
  const fs = require('node:fs')
  const ts = require('typescript')
  require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, filename)
  const { LumasDatabase } = require('../electron/main/db.ts')
  const db = new LumasDatabase(':memory:')
  try {
    const original = db.createConversation({ title: 'Investigate timeout', workspacePath: 'C:/projects/sample' })
    const other = db.createConversation({ title: 'Second chat' })
    db.saveMessage({ id: 'user-one', conversationId: original.id, role: 'user', content: 'Find the timeout cause', createdAt: '2026-11-27T00:00:00.000Z' })
    db.saveMessage({ id: 'assistant-one', conversationId: original.id, role: 'assistant', content: 'The provider timed out', createdAt: '2026-11-27T00:00:01.000Z' })

    db.renameConversation(other.id, 'A renamed chat')
    assert.equal(db.getConversation(other.id).title, 'A renamed chat')
    db.pinConversation(original.id, true)
    assert.equal(db.getConversation(original.id).pinned, true)
    assert.equal(db.listConversations()[0].id, original.id)
    db.archiveConversation(original.id, true)
    assert.equal(db.getConversation(original.id).archived, true)
    assert.equal(db.getActiveConversationId(), other.id)
    db.archiveConversation(original.id, false)

    const branch = db.forkConversation(original.id)
    assert.equal(db.getActiveConversationId(), branch.id)
    assert.match(branch.title, /^Branch of Investigate timeout/)
    assert.equal(branch.workspacePath, original.workspacePath)
    assert.equal(db.getMessages(branch.id).length, 2)
    assert.notEqual(db.getMessages(branch.id)[0].id, 'user-one')
    assert.equal(db.getMessages(branch.id)[0].content, 'Find the timeout cause')
    assert.equal(db.getConversation(original.id).pinned, true)
    const branchAtMessage = db.forkConversation(original.id, 'user-one')
    assert.equal(db.getMessages(branchAtMessage.id).length, 1)
    assert.equal(db.getMessages(branchAtMessage.id)[0].content, 'Find the timeout cause')
    console.log('Passed rename persistence, pinned ordering, archive/restore and independent chat branching.')
  } finally {
    db.close()
  }
}
