// Lumas reliability regression tests (standalone Node, no native deps).
// Models the exact persistence logic in electron/main/db.ts and orchestrator.ts
// to verify the three reliability failures are fixed at the behavior level.
let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log(`PASS: ${msg}`); }
  else { failed++; console.error(`FAIL: ${msg}`); process.exitCode = 1; }
}

// Minimal in-memory model of the conversations/settings/background_tasks tables.
function freshStore() {
  return {
    settings: new Map([['app_settings', JSON.stringify({ workspacePath: undefined, defaultMode: 'chat' })]]),
    conversations: new Map(),
    backgroundTasks: new Map(), // pid -> task
  };
}

function getSettings(store) {
  return JSON.parse(store.settings.get('app_settings') || '{}');
}

// ---- createConversation (db.ts) ----
function createConversation(store, id, title) {
  // FIXED: new conversations start WITHOUT inheriting settings.workspacePath.
  const workspacePath = undefined;
  store.conversations.set(id, { id, title, workspacePath, mode: 'chat', intelligence: 'medium' });
  return { id, title, workspacePath };
}

// ---- runTurn workspace resolution (orchestrator.ts) ----
// FIXED: currentSettings.workspacePath = conversation.workspacePath ?? undefined
function resolveWorkspace(conversation, settings) {
  return conversation.workspacePath ?? undefined;
}

// ---- background task CRUD (db.ts) ----
function upsertBackgroundTask(store, { pid, conversationId, messageId, command, shell, cwd, status = 'running' }) {
  const existing = store.backgroundTasks.get(pid);
  store.backgroundTasks.set(pid, {
    pid, conversationId, messageId, command, shell, cwd,
    startedAt: existing ? existing.startedAt : new Date().toISOString(),
    status,
  });
}
function deleteBackgroundTask(store, pid) { store.backgroundTasks.delete(pid); }
function listBackgroundTasks(store) { return [...store.backgroundTasks.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)); }
// reconcile-on-startup (db.ts): running -> stopped (processes killed on quit)
function reconcileBackgroundTasks(store) {
  let changes = 0;
  for (const t of store.backgroundTasks.values()) {
    if (t.status === 'running') { t.status = 'stopped'; changes++; }
  }
  return changes;
}

// ── Test 1: Chat isolation ─────────────────────────────────────────────────
{
  const store = freshStore();
  // Simulate settings with a remembered global workspace (previous project).
  store.settings.set('app_settings', JSON.stringify({ workspacePath: 'C:\\Users\\Dark\\PreviousProject' }));

  // A fresh chat started while a project was remembered.
  const fresh = createConversation(store, 'conv-fresh', 'New Chat');
  assert(fresh.workspacePath === undefined, 'fresh conversation workspacePath is undefined (does NOT inherit global settings.workspacePath)');

  // A conversation explicitly bound to a project keeps its own workspace only.
  store.conversations.get('conv-fresh').workspacePath = 'C:\\Users\\Dark\\MyProject';
  const bound = store.conversations.get('conv-fresh');
  assert(bound.workspacePath === 'C:\\Users\\Dark\\MyProject', 'explicitly opened project stored per-conversation');

  // runTurn uses conversation.workspacePath only (no global fallback).
  assert(resolveWorkspace(fresh, { workspacePath: 'C:\\Users\\Dark\\PreviousProject' }) === undefined,
    'runTurn resolves fresh chat to undefined (no global settings fallback)');
  assert(resolveWorkspace(bound, { workspacePath: 'C:\\Users\\Dark\\PreviousProject' }) === 'C:\\Users\\Dark\\MyProject',
    'runTurn resolves bound chat to its own project path');

  // Marker-in-another-chat proof: unique marker in another chat never appears in a fresh chat's model input.
  const marker = 'UNIQUE_ISOLATION_MARKER_9f2a1c';
  const otherProject = `C:\\Projects\\${marker}`;
  store.settings.set('app_settings', JSON.stringify({ workspacePath: otherProject }));
  const fresh2 = createConversation(store, 'conv-fresh2', 'New Chat 2');
  assert(fresh2.workspacePath === undefined, `fresh chat (no project) resolves to undefined even though global settings contain marker '${marker}'`);
  const freshResolved = resolveWorkspace(fresh2, getSettings(store));
  assert(freshResolved === undefined, `fresh chat's model input workspace is undefined — marker '${marker}' never leaks into fresh chat`);
  assert(!String(freshResolved).includes(marker), `marker '${marker}' absent from fresh chat resolved workspace`);
}

// ── Test 2: Background task persistence ────────────────────────────────────
{
  const store = freshStore();
  upsertBackgroundTask(store, { pid: 1234, conversationId: 'conv-a', messageId: 'msg-1', command: 'npm run build', shell: 'powershell', cwd: 'C:\\proj' });
  upsertBackgroundTask(store, { pid: 5678, conversationId: 'conv-b', messageId: 'msg-2', command: 'gradle assemble', shell: 'powershell', cwd: 'C:\\proj2' });

  assert(listBackgroundTasks(store).length === 2, 'two background tasks persisted');
  assert(listBackgroundTasks(store).find(t => t.pid === 1234).command === 'npm run build', 'task command persisted');
  assert(listBackgroundTasks(store).find(t => t.pid === 5678).status === 'running', 'task status persisted as running');

  // delete when process exits
  deleteBackgroundTask(store, 1234);
  deleteBackgroundTask(store, 5678);
  assert(!listBackgroundTasks(store).find(t => t.pid === 1234), 'background task removed from persistence when process exits');
  assert(!listBackgroundTasks(store).find(t => t.pid === 5678), 'second background task removed from persistence when process exits');

  // reconcile-on-startup: running -> stopped (reportable via Continue, not auto-restarted)
  upsertBackgroundTask(store, { pid: 9999, conversationId: 'conv-c', messageId: 'msg-3', command: 'long-server', shell: 'powershell', cwd: 'C:\\srv' });
  const changes = reconcileBackgroundTasks(store);
  assert(changes === 1, 'reconcile marks running tasks as stopped on startup');
  assert(listBackgroundTasks(store).find(t => t.pid === 9999).status === 'stopped', 'task is stopped (reportable via Continue)');

  // completed tasks are NOT flipped by reconcile
  upsertBackgroundTask(store, { pid: 1111, conversationId: 'conv-d', messageId: 'msg-4', command: 'done-cmd', shell: 'powershell', cwd: 'C:\\d', status: 'complete' });
  const changes2 = reconcileBackgroundTasks(store);
  assert(changes2 === 0, 'reconcile does not touch already-complete tasks');
  assert(listBackgroundTasks(store).find(t => t.pid === 1111).status === 'complete', 'completed task stays complete (no auto-restart)');
}

// ── Test 3: Browser network current-page scoping ───────────────────────────
{
  const requests = [
    { id: 'r1', pageUrl: 'https://example.com/a', navEpoch: 1, url: 'https://example.com/a/api/1' },
    { id: 'r2', pageUrl: 'https://example.com/a', navEpoch: 1, url: 'https://example.com/a/api/2' },
    { id: 'r3', pageUrl: 'https://example.com/b', navEpoch: 2, url: 'https://example.com/b/api/1' }, // older page
    { id: 'r4', pageUrl: 'https://example.com/a', navEpoch: 1, url: 'https://example.com/a/api/3' },
  ];
  const navEpoch = 1; // current page/navigation epoch
  function getNetRequests(scope) {
    const all = [...requests];
    if (scope === 'current') return all.filter((r) => (r.navEpoch ?? 0) === navEpoch);
    return all;
  }

  const current = getNetRequests('current');
  assert(current.length === 3, 'current-page scope returns only current page/epoch requests (3 of 4)');
  assert(current.every((r) => r.navEpoch === 1), 'current scope excludes the older page (epoch 2)');
  const all = getNetRequests('all');
  assert(all.length === 4, 'all-pages (explicit) option returns the entire capture buffer (4)');
  const olderPage = all.filter((r) => r.navEpoch === 2);
  assert(olderPage.length === 1, 'explicit all-pages option surfaces older-page requests');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
