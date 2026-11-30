const path = require('path');
const { LumasDatabase } = require(path.resolve(__dirname, '../out/main/index.js'));
const fs = require('fs');
const os = require('os');
const assert = require('assert');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumas-real-db-test-'));
const dbPath = path.join(tmpDir, 'lumas.db');

try {
  const db = new LumasDatabase(dbPath);
  
  // 1. Settings has a global workspace path
  db.saveSettings({ workspacePath: 'C:\\Users\\Dark\\OldProject' });
  assert.strictEqual(db.getSettings().workspacePath, 'C:\\Users\\Dark\\OldProject');

  // 2. Fresh conversation without workspacePath
  const conv1 = db.createConversation();
  assert.strictEqual(conv1.workspacePath, undefined, 'Fresh conversation must have undefined workspacePath');

  // 3. Explicit No-Project conversation ({ workspacePath: null })
  const conv2 = db.createConversation({ title: 'Zero Project', workspacePath: null });
  assert.strictEqual(conv2.workspacePath, undefined, 'Null workspacePath must persist as undefined/null');

  // 4. Bound conversation ({ workspacePath: 'C:\\Projects\\App' })
  const conv3 = db.createConversation({ title: 'Bound Project', workspacePath: 'C:\\Projects\\App' });
  assert.strictEqual(conv3.workspacePath, 'C:\\Projects\\App', 'Bound workspacePath must be preserved');

  // 5. Background task upsert, reconcile on startup
  db.upsertBackgroundTask({
    pid: 9901,
    conversationId: conv1.id,
    messageId: 'msg-1',
    command: 'npm run build',
    status: 'running'
  });
  db.upsertBackgroundTask({
    pid: 9902,
    conversationId: conv2.id,
    messageId: 'msg-2',
    command: 'gradle assemble',
    status: 'running'
  });
  let tasks = db.listBackgroundTasks();
  assert.strictEqual(tasks.length, 2, 'Two background tasks persisted');

  const reconciled = db.reconcileBackgroundTasks();
  assert.strictEqual(reconciled, 2, 'Reconcile changes 2 running tasks to stopped');

  tasks = db.listBackgroundTasks();
  assert.strictEqual(tasks[0].status, 'stopped');
  assert.strictEqual(tasks[1].status, 'stopped');

  // 6. Delete task when done
  db.deleteBackgroundTask(9901);
  db.deleteBackgroundTask(9902);
  assert.strictEqual(db.listBackgroundTasks().length, 0, 'Tasks deleted on exit');

  // 7. markInterruptedOnStartup cleans up stale running steps in messages
  const msgId = 'msg-interrupted-1';
  db.saveMessage({
    id: msgId,
    conversationId: conv1.id,
    role: 'assistant',
    content: 'Running build...',
    streaming: true,
    steps: [
      {
        id: 'step-1',
        title: 'Build',
        status: 'running',
        background: true,
        command: 'npm run dev'
      }
    ]
  });

  const interruptedCount = db.markInterruptedOnStartup();
  assert.ok(interruptedCount >= 1, 'markInterruptedOnStartup fixed running/streaming message');

  const recoveredMsg = db.getMessage(msgId);
  assert.strictEqual(recoveredMsg.streaming, false, 'Message streaming cleared');
  assert.strictEqual(recoveredMsg.steps[0].status, 'error', 'Running background step changed to error');
  assert.strictEqual(recoveredMsg.steps[0].background, false, 'background flag cleared');

  console.log('ALL REAL DATABASE AND STARTUP TESTS PASSED SUCCESSFULLY!');
} finally {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (e) {}
}
process.exit(0);
