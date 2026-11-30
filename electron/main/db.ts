import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { ConversationMemory } from './conversation-memory'
import { BUILTIN_EXPERTS } from '../../src/shared/contracts'
import type {
  AboutDiagnosticsInfo,
  AgentMemoryItem,
  AppSettings,
  AuditLogEntry,
  Attachment,
  ChatMessage,
  ChatMode,
  ChatTimelineItem,
  ChatToolStep,
  ConversationSummary,
  CreateConversationOptions,
  ExpertProfile,
  IntelligenceLevel,
  ModelOption,
  McpServerConfig,
  PluginAccount,
  ProviderInput,
  ProviderKind,
  ProviderRecord,
  TrajectoryEvent,
  UsageAndStatsSummary,
  UsageDailyBucket,
  UsageModelBreakdown,
  UsageRecordItem,
  UsageTimeRange,
} from '../../src/shared/contracts'
import { AGENT_SKILL_IDS, PROVIDER_PRESETS } from '../../src/shared/contracts'
import { SecretVault, normalizeApiKeyList } from './vault'
import { hasMcpValues, protectMcpConfig, publicMcpConfig, resolveMcpConfig, type StoredMcpServer } from './mcp-credentials'

export const DEFAULT_ANTIGRAVITY_MODEL_URL = 'http://127.0.0.1:11435/v1'
export const DEFAULT_COLLABORATION_RELAY_URL = 'http://127.0.0.1:11436'
export const DEFAULT_ANTIGRAVITY_PROVIDER_ID = 'antigravity-local'

export interface DecryptedProvider {
  record: ProviderRecord
  apiKey?: string
  apiKeys?: string[]
  customHeaders: Record<string, string>
}

export interface AuditLogInput {
  conversationId?: string
  actionType: string
  commandOrTarget: string
  shell?: string
  cwd?: string
  sensitive: boolean
  approved: boolean
  exitCode?: number | null
  durationMs?: number
  detail?: string
}

interface ProviderRow {
  id: string
  name: string
  kind: string
  base_url: string
  model_id: string
  account_id: string | null
  region: string | null
  enabled: number
  api_key_enc: string | null
  custom_headers_enc: string | null
}

interface ModelRow {
  id: string
  provider_id: string
  name: string
  context_window: number | null
  capabilities_json: string
}

interface ConversationRow {
  id: string
  title: string
  provider_id: string | null
  model_id: string | null
  mode: string
  intelligence: string
  workspace_path: string | null
  updated_at: string
  pinned?: number | null
  archived?: number | null
  expert_id?: string | null
}

interface MessageRow {
  id: string
  conversation_id: string
  role: string
  content: string
  thinking_text: string | null
  meta_json: string | null
  attachments_json: string | null
  status: string | null
  created_at: string
}

const visibleMessagesSql = `SELECT id, conversation_id, role, content, thinking_text, meta_json, attachments_json, status, created_at
  FROM messages WHERE conversation_id = ? AND NOT (
    role = 'assistant' AND trim(content) = '' AND trim(COALESCE(thinking_text, '')) = ''
    AND COALESCE(meta_json, '') = '' AND COALESCE(attachments_json, '') = '' AND status != 'error'
  )`

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  sendOnEnter: true,
  streamResponses: true,
  notifications: true,
  confirmDestructiveActions: true,
  queueMode: 'after_completion',
  profileName: '',
  compactMode: false,
  fontSize: 'normal',
  defaultMode: 'chat',
  rememberContext: true,
  enabledSkills: [...AGENT_SKILL_IDS],
  customSkills: [],
  mcpServers: [],
  favoriteModels: [],
  workflows: [],
  recentWorkspaces: [],
  defaultProviderId: DEFAULT_ANTIGRAVITY_PROVIDER_ID,
  defaultModelId: 'default',
  maxRetries: 9,
  defaultIntelligence: 'medium',
  workspacePath: undefined,
  globalInstructions: '',
  bridgeUrl: DEFAULT_COLLABORATION_RELAY_URL,
  autoCheckUpdates: true,
  browserNetworkTools: false,
}

/**
 * SQLite persistence layer for Lumas conversations, providers, models, settings, and audit logs.
 * API keys and custom headers are stored strictly encrypted via SecretVault (Windows DPAPI).
 */
export class LumasDatabase {
  private readonly db: Database.Database
  readonly memory: ConversationMemory

  constructor(
    dbPath: string,
    private readonly vault: SecretVault = new SecretVault(),
  ) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true })
    }
    this.db = new Database(dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.migrate()
    this.memory = new ConversationMemory(this.db)
    this.seedDefaults()
    this.migrateMcpCredentials()
  }

  close(): void {
    this.db.close()
  }

  /** On every startup: recover any interrupted streaming assistant turns and scan for
   *  conversations whose last message is a user message, recording them in interrupted_tasks. */
  markInterruptedOnStartup(): void {
    const now = new Date().toISOString()
    const upsert = this.db.prepare(`
      INSERT OR REPLACE INTO interrupted_tasks (conversation_id, user_content, attachments_json, saved_at)
      VALUES (?, ?, ?, ?)
    `)

    // 1) Finalize any leftover status='streaming' assistant messages from an abrupt exit/crash
    const streamingRows = this.db.prepare(
      `SELECT id, conversation_id, meta_json FROM messages WHERE status = 'streaming'`
    ).all() as Array<{ id: string; conversation_id: string; meta_json: string | null }>

    for (const row of streamingRows) {
      let nextMetaJson = row.meta_json
      if (row.meta_json) {
        try {
          const parsed = JSON.parse(row.meta_json) as { steps?: ChatToolStep[]; timeline?: ChatTimelineItem[] }
          if (Array.isArray(parsed.steps)) {
            parsed.steps = parsed.steps.map((step) =>
              step.status === 'running' || step.status === 'awaiting_approval'
                ? { ...step, status: 'error', output: step.output || 'Interrupted when app closed.' }
                : step,
            )
          }
          if (Array.isArray(parsed.timeline)) {
            parsed.timeline = parsed.timeline.map((item) =>
              item.kind === 'thinking' && !item.done ? { ...item, done: true } : item,
            )
          }
          nextMetaJson = JSON.stringify(parsed)
        } catch {
          // keep original meta_json if malformed
        }
      }
      this.db.prepare(
        `UPDATE messages SET status = 'error', meta_json = ? WHERE id = ?`
      ).run(nextMetaJson, row.id)

      const lastUser = this.db.prepare(
        `SELECT content, attachments_json FROM messages WHERE conversation_id = ? AND role = 'user' ORDER BY created_at DESC, rowid DESC LIMIT 1`
      ).get(row.conversation_id) as { content: string; attachments_json: string | null } | undefined
      if (lastUser) {
        upsert.run(row.conversation_id, lastUser.content, lastUser.attachments_json, now)
      }
    }

    // 2) Also detect conversations whose latest message is role='user' (interrupted before assistant emitted)
    const rows = this.db.prepare(`
      SELECT m.conversation_id, m.content, m.attachments_json
      FROM messages m
      INNER JOIN (
        SELECT conversation_id, MAX(created_at || rowid) AS last_key
        FROM messages
        GROUP BY conversation_id
      ) latest ON m.conversation_id = latest.conversation_id
        AND (m.created_at || m.rowid) = latest.last_key
      WHERE m.role = 'user'
    `).all() as Array<{ conversation_id: string; content: string; attachments_json: string | null }>

    for (const row of rows) {
      upsert.run(row.conversation_id, row.content, row.attachments_json, now)
    }
  }

  saveInterruptedTask(conversationId: string, userContent: string, attachmentsJson: string | null): void {
    this.db.prepare(`
      INSERT OR REPLACE INTO interrupted_tasks (conversation_id, user_content, attachments_json, saved_at)
      VALUES (?, ?, ?, ?)
    `).run(conversationId, userContent, attachmentsJson, new Date().toISOString())
  }

  getInterruptedTask(conversationId: string): { conversationId: string; userContent: string; attachmentsJson: string | null; savedAt: string } | null {
    const row = this.db.prepare(
      'SELECT conversation_id, user_content, attachments_json, saved_at FROM interrupted_tasks WHERE conversation_id = ?'
    ).get(conversationId) as { conversation_id: string; user_content: string; attachments_json: string | null; saved_at: string } | undefined
    if (!row) return null
    return { conversationId: row.conversation_id, userContent: row.user_content, attachmentsJson: row.attachments_json, savedAt: row.saved_at }
  }

  clearInterruptedTask(conversationId: string): void {
    this.db.prepare('DELETE FROM interrupted_tasks WHERE conversation_id = ?').run(conversationId)
  }

  upsertBackgroundTask(input: {
    pid: number
    conversationId: string
    messageId: string
    command: string
    shell?: string
    cwd?: string
    status?: 'running' | 'complete' | 'error' | 'stopped'
  }): void {
    this.db.prepare(`
      INSERT OR REPLACE INTO background_tasks (pid, conversation_id, message_id, command, shell, cwd, started_at, status)
      VALUES (?, ?, ?, ?, ?, ?, COALESCE((SELECT started_at FROM background_tasks WHERE pid = ?), ?), ?)
    `).run(
      input.pid,
      input.conversationId,
      input.messageId,
      input.command,
      input.shell ?? null,
      input.cwd ?? null,
      input.pid,
      new Date().toISOString(),
      input.status ?? 'running',
    )
  }

  deleteBackgroundTask(pid: number): void {
    this.db.prepare('DELETE FROM background_tasks WHERE pid = ?').run(pid)
  }

  listBackgroundTasks(): Array<{
    pid: number
    conversationId: string
    messageId: string
    command: string
    shell: string | null
    cwd: string | null
    startedAt: string
    status: string
  }> {
    const rows = this.db.prepare(`
      SELECT pid, conversation_id, message_id, command, shell, cwd, started_at, status
      FROM background_tasks ORDER BY started_at DESC
    `).all() as Array<{
      pid: number
      conversation_id: string
      message_id: string
      command: string
      shell: string | null
      cwd: string | null
      started_at: string
      status: string
    }>
    return rows.map((row) => ({
      pid: row.pid,
      conversationId: row.conversation_id,
      messageId: row.message_id,
      command: row.command,
      shell: row.shell,
      cwd: row.cwd,
      startedAt: row.started_at,
      status: row.status,
    }))
  }

  /** On startup, background processes were killed on the previous quit, so any
   *  task still marked 'running' can no longer be live. Mark them stopped so the
   *  UI can report interrupted work and offer Continue without auto-restarting. */
  reconcileBackgroundTasks(): number {
    const result = this.db.prepare(
      `UPDATE background_tasks SET status = 'stopped' WHERE status = 'running'`,
    ).run()
    return result.changes ?? 0
  }

  getExperts(): ExpertProfile[] {
    const rows = this.db.prepare(`
      SELECT id, name, description, category, icon, system_prompt, instructions, default_tools, preferred_model_id, starter_prompts, is_builtin, created_at, updated_at
      FROM experts WHERE is_builtin = 0 ORDER BY name
    `).all() as Array<{
      id: string
      name: string
      description: string | null
      category: string | null
      icon: string | null
      system_prompt: string
      instructions: string | null
      default_tools: string | null
      preferred_model_id: string | null
      starter_prompts: string | null
    }>
    const custom = rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description ?? '',
      category: (row.category ?? 'custom') as ExpertProfile['category'],
      icon: row.icon ?? 'UserRound',
      systemPrompt: row.system_prompt,
      instructions: row.instructions ?? undefined,
      defaultTools: row.default_tools ? JSON.parse(row.default_tools) : [],
      preferredModelId: row.preferred_model_id || undefined,
      starterPrompts: row.starter_prompts ? JSON.parse(row.starter_prompts) : [],
      isBuiltin: false,
    }))
    return [...BUILTIN_EXPERTS, ...custom]
  }

  saveExpert(input: ExpertProfile): ExpertProfile[] {
    const now = new Date().toISOString()
    if (input.isBuiltin) {
      return this.getExperts()
    }
    this.db.prepare(`
      INSERT OR REPLACE INTO experts (id, name, description, category, icon, system_prompt, instructions, default_tools, preferred_model_id, starter_prompts, is_builtin, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, COALESCE((SELECT created_at FROM experts WHERE id = ?), ?), ?)
    `).run(
      input.id,
      input.name,
      input.description ?? null,
      input.category ?? 'custom',
      input.icon ?? 'UserRound',
      input.systemPrompt,
      input.instructions ?? null,
      input.defaultTools ? JSON.stringify(input.defaultTools) : null,
      input.preferredModelId ?? null,
      input.starterPrompts ? JSON.stringify(input.starterPrompts) : null,
      input.id,
      now,
      now,
    )
    return this.getExperts()
  }

  deleteExpert(id: string): ExpertProfile[] {
    this.db.prepare(`DELETE FROM experts WHERE id = ? AND is_builtin = 0`).run(id)
    return this.getExperts()
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS plugin_accounts (
        id TEXT PRIMARY KEY,
        service TEXT NOT NULL,
        label TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        credentials_enc TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        base_url TEXT NOT NULL,
        model_id TEXT NOT NULL,
        account_id TEXT,
        region TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        api_key_enc TEXT,
        custom_headers_enc TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS models (
        id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        name TEXT NOT NULL,
        context_window INTEGER,
        capabilities_json TEXT NOT NULL,
        is_manual INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (id, provider_id),
        FOREIGN KEY (provider_id) REFERENCES providers(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        provider_id TEXT,
        model_id TEXT,
        workspace_path TEXT,
        mode TEXT NOT NULL DEFAULT 'chat',
        intelligence TEXT NOT NULL DEFAULT 'medium',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        thinking_text TEXT,
        meta_json TEXT,
        attachments_json TEXT,
        status TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
        ON messages(conversation_id, created_at);

      CREATE TABLE IF NOT EXISTS message_images (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        bytes BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_message_images_message ON message_images(message_id);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        conversation_id TEXT,
        action_type TEXT NOT NULL,
        command_or_target TEXT NOT NULL,
        shell TEXT,
        cwd TEXT,
        sensitive INTEGER NOT NULL DEFAULT 0,
        approved INTEGER NOT NULL DEFAULT 0,
        exit_code INTEGER,
        duration_ms INTEGER,
        detail TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audit_logs_conversation_created
        ON audit_logs(conversation_id, created_at);

      CREATE TABLE IF NOT EXISTS interrupted_tasks (
        conversation_id TEXT PRIMARY KEY,
        user_content TEXT NOT NULL,
        attachments_json TEXT,
        saved_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS background_tasks (
        pid INTEGER PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        command TEXT NOT NULL,
        shell TEXT,
        cwd TEXT,
        started_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running'
      );
      CREATE TABLE IF NOT EXISTS experts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        category TEXT,
        icon TEXT,
        system_prompt TEXT NOT NULL,
        instructions TEXT,
        default_tools TEXT,
        preferred_model_id TEXT,
        starter_prompts TEXT,
        is_builtin INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS usage_records (
        id TEXT PRIMARY KEY,
        conversation_id TEXT,
        provider_id TEXT,
        provider_name TEXT NOT NULL DEFAULT '',
        model_id TEXT NOT NULL DEFAULT '',
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'estimated',
        status TEXT NOT NULL DEFAULT 'ok',
        latency_ms INTEGER,
        first_token_ms INTEGER,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_usage_records_created
        ON usage_records(created_at DESC);

      CREATE TABLE IF NOT EXISTS agent_memories (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'preference',
        confidence REAL DEFAULT 1.0,
        source_conversation_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_memories_cat ON agent_memories(category, updated_at DESC);

      CREATE TABLE IF NOT EXISTS trajectory_events (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        step_seq INTEGER NOT NULL DEFAULT 0,
        ts REAL NOT NULL,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        tool_name TEXT,
        args_json TEXT,
        result_text TEXT,
        duration_ms REAL,
        ttft_ms REAL,
        tokens_prompt INTEGER,
        tokens_completion INTEGER,
        tokens_total INTEGER,
        tokens_per_sec REAL,
        status TEXT NOT NULL DEFAULT 'ok'
      );
      CREATE INDEX IF NOT EXISTS idx_trajectory_conv ON trajectory_events(conversation_id, ts ASC);
    `)

    const providerCols = this.db.prepare("PRAGMA table_info('providers')").all() as Array<{ name: string }>
    const providerColNames = new Set(providerCols.map((c) => c.name))
    if (!providerColNames.has('account_id')) {
      this.db.exec('ALTER TABLE providers ADD COLUMN account_id TEXT')
    }
    if (!providerColNames.has('region')) {
      this.db.exec('ALTER TABLE providers ADD COLUMN region TEXT')
    }

    const messageCols = this.db.prepare("PRAGMA table_info('messages')").all() as Array<{ name: string }>
    const colNames = new Set(messageCols.map((c) => c.name))
    if (!colNames.has('thinking_text')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN thinking_text TEXT')
    }
    if (!colNames.has('meta_json')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN meta_json TEXT')
    }
    const conversationColumns = this.db.prepare("PRAGMA table_info('conversations')").all() as Array<{ name: string }>
    if (!conversationColumns.some(column => column.name === 'workspace_path')) {
      this.db.exec('ALTER TABLE conversations ADD COLUMN workspace_path TEXT')
    }
    if (!conversationColumns.some(column => column.name === 'pinned')) {
      this.db.exec('ALTER TABLE conversations ADD COLUMN pinned INTEGER DEFAULT 0')
    }
    if (!conversationColumns.some(column => column.name === 'archived')) {
      this.db.exec('ALTER TABLE conversations ADD COLUMN archived INTEGER NOT NULL DEFAULT 0')
    }
    if (!conversationColumns.some(column => column.name === 'expert_id')) {
      this.db.exec("ALTER TABLE conversations ADD COLUMN expert_id TEXT DEFAULT 'general-assistant'")
    }
  }

  private seedDefaults(): void {
    const now = new Date().toISOString()
    const existingRows = this.db
      .prepare('SELECT id, kind FROM providers')
      .all() as Array<{ id: string; kind: string }>
    const existingIds = new Set(existingRows.map((row) => row.id))
    const existingKinds = new Set(existingRows.map((row) => row.kind))

    if (existingRows.length === 0 || (!existingIds.has(DEFAULT_ANTIGRAVITY_PROVIDER_ID) && !existingKinds.has('antigravity'))) {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO providers (id, name, kind, base_url, model_id, account_id, region, enabled, api_key_enc, custom_headers_enc, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, 1, NULL, NULL, ?, ?)`,
        )
        .run(
          DEFAULT_ANTIGRAVITY_PROVIDER_ID,
          'Antigravity Local Bridge',
          'antigravity',
          DEFAULT_ANTIGRAVITY_MODEL_URL,
          'default',
          now,
          now,
        )

      this.db
        .prepare(
          `INSERT OR IGNORE INTO models (id, provider_id, name, context_window, capabilities_json, is_manual, updated_at)
           VALUES (?, ?, ?, NULL, '{}', 1, ?)`,
        )
        .run('default', DEFAULT_ANTIGRAVITY_PROVIDER_ID, 'default', now)
      existingIds.add(DEFAULT_ANTIGRAVITY_PROVIDER_ID)
      existingKinds.add('antigravity')
    }

    // Pre-install all built-in FCC provider presets cleanly (disabled until user configures keys or local server is detected).
    const insertPreset = this.db.prepare(
      `INSERT OR IGNORE INTO providers (id, name, kind, base_url, model_id, account_id, region, enabled, api_key_enc, custom_headers_enc, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, 0, NULL, NULL, ?, ?)`,
    )
    this.db.transaction(() => {
      for (const preset of PROVIDER_PRESETS) {
        if (preset.kind === 'custom' || preset.kind === 'antigravity') continue
        const presetId = `preset-${preset.kind}`
        if (existingIds.has(presetId) || existingKinds.has(preset.kind)) continue
        insertPreset.run(
          presetId,
          preset.label,
          preset.kind,
          preset.defaultBaseUrl,
          preset.defaultModelId,
          preset.defaultRegion ?? null,
          now,
          now,
        )
      }
      this.db
        .prepare(
          "UPDATE providers SET model_id = '@cf/black-forest-labs/flux-1-schnell' WHERE id = 'preset-cloudflare' AND (model_id LIKE '%kimi%' OR model_id = '')",
        )
        .run()
    })()

    const existingSettings = this.getSettingValue<AppSettings>('app_settings')
    if (!existingSettings) {
      this.setSettingValue('app_settings', DEFAULT_SETTINGS)
    }
  }

  private getSettingValue<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key) as
      | { value_json: string }
      | undefined
    if (!row) return undefined
    return JSON.parse(row.value_json) as T
  }

  private setSettingValue(key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value_json) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(key, JSON.stringify(value))
  }

  private migrateMcpCredentials(): void {
    const stored = this.getSettingValue<Omit<Partial<AppSettings>, 'mcpServers'> & { mcpServers?: StoredMcpServer[] }>('app_settings')
    const configs: StoredMcpServer[] = stored?.mcpServers ?? []
    if (!configs.some(cfg => !cfg.credentialsEnc && hasMcpValues(cfg)) || !this.vault.isAvailable()) return
    this.db.pragma('secure_delete = ON')
    let protectedConfigs: StoredMcpServer[]
    try {
      protectedConfigs = configs.map(cfg => cfg.credentialsEnc ? cfg : protectMcpConfig(cfg, cfg, this.vault))
    } catch {
      // Some keychains report available before the logged-in account can encrypt.
      // Leave the original catalog intact and retry the migration on next launch.
      console.warn('Lumas could not protect legacy MCP credentials with the OS keychain yet.')
      return
    }
    this.setSettingValue('app_settings', { ...stored, mcpServers: protectedConfigs })
    this.db.pragma('wal_checkpoint(TRUNCATE)')
  }

  resolveMcpCredentials(config: McpServerConfig): McpServerConfig {
    const settings = this.getSettingValue<{ mcpServers?: StoredMcpServer[] }>('app_settings')
    return resolveMcpConfig(config, settings?.mcpServers?.find(server => server.id === config.id), this.vault)
  }

  readMcpOAuth(id: string, url: string): string | undefined {
    const stored = this.getSettingValue<{ mcpServers?: StoredMcpServer[] }>('app_settings')
    const entry = stored?.mcpServers?.find(server => server.id === id && server.transport === 'http' && server.auth === 'browser' && server.url === url)
    return this.vault.decryptSecret(entry?.oauthEnc)
  }

  writeMcpOAuth(id: string, url: string, record: string): void {
    const stored = this.getSettingValue<{ mcpServers?: StoredMcpServer[] }>('app_settings')
    const entry = stored?.mcpServers?.find(server => server.id === id && server.transport === 'http' && server.auth === 'browser' && server.url === url && server.enabled)
    if (!entry) throw new Error('This connection changed while signing in. Open the saved connection and try again.')
    entry.oauthEnc = this.vault.encryptSecret(record)
    this.setSettingValue('app_settings', stored)
  }

  getSettings(): AppSettings {
    const stored = this.getSettingValue<Partial<AppSettings>>('app_settings')
    const rawBridgeUrl = stored?.bridgeUrl
    const bridgeUrl =
      !rawBridgeUrl || rawBridgeUrl === DEFAULT_ANTIGRAVITY_MODEL_URL
        ? DEFAULT_COLLABORATION_RELAY_URL
        : rawBridgeUrl
    const requestedProvider = stored?.defaultProviderId || DEFAULT_SETTINGS.defaultProviderId
    const provider = this.db.prepare(
      'SELECT id, model_id FROM providers WHERE enabled = 1 ORDER BY (id = ?) DESC, created_at ASC LIMIT 1',
    ).get(requestedProvider ?? '') as { id: string; model_id: string } | undefined
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      mcpServers: (stored?.mcpServers ?? []).map(publicMcpConfig),
      defaultProviderId: provider?.id,
      defaultModelId: provider &&
        ((provider.id === requestedProvider ? stored?.defaultModelId : undefined) || provider.model_id || undefined),
      bridgeUrl,
      recentWorkspaces: stored?.recentWorkspaces ?? (stored?.workspacePath ? [stored.workspacePath] : []),
    }
  }

  rememberWorkspace(workspacePath: string): AppSettings {
    const recents = this.getSettings().recentWorkspaces ?? []
    const matches = (entry: string) => process.platform === 'win32'
      ? entry.toLowerCase() === workspacePath.toLowerCase()
      : entry === workspacePath
    return this.saveSettings({
      workspacePath,
      recentWorkspaces: [workspacePath, ...recents.filter(entry => !matches(entry))].slice(0, 12),
    })
  }

  clearWorkspace(): AppSettings {
    return this.saveSettings({
      workspacePath: undefined,
    })
  }

  saveSettings(patch: Partial<AppSettings>): AppSettings {
    const prior = this.getSettingValue<{ mcpServers?: StoredMcpServer[] }>('app_settings')?.mcpServers ?? []
    const next: AppSettings = {
      ...this.getSettings(),
      ...patch,
      mcpServers: patch.mcpServers?.map(config => {
        const previous = prior.find(s => s.id === config.id)
        const protectedConfig = protectMcpConfig(config, previous, this.vault)
        if (config.transport === 'http' && config.auth === 'browser' && config.url === previous?.url && previous?.oauthEnc) {
          protectedConfig.oauthEnc = previous.oauthEnc
        }
        return protectedConfig
      }) ?? prior,
    }
    if (!next.bridgeUrl) {
      next.bridgeUrl = DEFAULT_COLLABORATION_RELAY_URL
    }
    this.setSettingValue('app_settings', next)
    return this.getSettings()
  }

  getActiveConversationId(): string | undefined {
    const activeId = this.getSettingValue<string | null>('active_conversation_id') || undefined
    if (!activeId) return undefined
    const exists = this.db.prepare('SELECT id FROM conversations WHERE id = ?').get(activeId) as
      | { id: string }
      | undefined
    return exists?.id
  }

  setActiveConversationId(conversationId: string | undefined): void {
    this.setSettingValue('active_conversation_id', conversationId ?? null)
  }

  private mapProviderRow(row: ProviderRow): ProviderRecord {
    let apiKeyCount = 0
    if (row.api_key_enc) {
      try {
        apiKeyCount = this.vault.decryptApiKeys(row.api_key_enc).keys.length
      } catch {
        apiKeyCount = 1
      }
    }
    return {
      id: row.id,
      name: row.name,
      kind: row.kind as ProviderKind,
      baseUrl: row.base_url,
      modelId: row.model_id,
      accountId: row.account_id ?? undefined,
      region: row.region ?? undefined,
      enabled: Boolean(row.enabled),
      hasApiKey: Boolean(row.api_key_enc),
      apiKeyCount,
      hasCustomHeaders: Boolean(row.custom_headers_enc),
    }
  }

  listPluginAccounts(): PluginAccount[] {
    const rows = this.db.prepare('SELECT id, service, label, enabled FROM plugin_accounts ORDER BY label, id')
      .all() as Array<Omit<PluginAccount, 'enabled'> & { enabled: number }>
    return rows.map(row => ({ ...row, enabled: Boolean(row.enabled) }))
  }

  insertPluginAccount(account: PluginAccount, credentials: string): void {
    this.db.prepare('INSERT INTO plugin_accounts (id, service, label, enabled, credentials_enc) VALUES (?, ?, ?, ?, ?)')
      .run(account.id, account.service, account.label, Number(account.enabled), this.vault.encryptSecret(credentials))
  }

  readPluginCredentials(id: string): string {
    const row = this.db.prepare('SELECT credentials_enc FROM plugin_accounts WHERE id = ?').get(id) as { credentials_enc: string } | undefined
    if (!row) throw new Error('This plugin account has been disconnected.')
    return this.vault.decryptSecret(row.credentials_enc)!
  }

  updatePluginCredentials(id: string, credentials: string): void {
    this.db.prepare('UPDATE plugin_accounts SET credentials_enc = ? WHERE id = ?')
      .run(this.vault.encryptSecret(credentials), id)
  }

  setPluginAccountEnabled(id: string, enabled: boolean): void {
    if (!this.db.prepare('UPDATE plugin_accounts SET enabled = ? WHERE id = ?').run(Number(enabled), id).changes) {
      throw new Error('This plugin account has been disconnected.')
    }
  }

  deletePluginAccount(id: string): void {
    this.db.prepare('DELETE FROM plugin_accounts WHERE id = ?').run(id)
  }

  listProviders(): ProviderRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, kind, base_url, model_id, account_id, region, enabled, api_key_enc, custom_headers_enc
         FROM providers ORDER BY enabled DESC, created_at ASC`,
      )
      .all() as ProviderRow[]
    return rows.map((row) => this.mapProviderRow(row))
  }

  getDecryptedProvider(providerId: string): DecryptedProvider | undefined {
    const row = this.db
      .prepare(
        `SELECT id, name, kind, base_url, model_id, account_id, region, enabled, api_key_enc, custom_headers_enc
         FROM providers WHERE id = ?`,
      )
      .get(providerId) as ProviderRow | undefined
    if (!row) return undefined

    const decryptedKeys = this.vault.decryptApiKeys(row.api_key_enc)
    return {
      record: this.mapProviderRow(row),
      apiKey: decryptedKeys.primary,
      apiKeys: decryptedKeys.keys,
      customHeaders: this.vault.decryptHeaders(row.custom_headers_enc),
    }
  }

  saveProvider(input: ProviderInput, discovered?: ModelOption[]): ProviderRecord {
    return this.db.transaction(() => {
      const saved = this.writeProvider(input)
      if (discovered) this.replaceDiscoveredModels(saved.id, discovered)
      return saved
    })()
  }

  private writeProvider(input: ProviderInput): ProviderRecord {
    const now = new Date().toISOString()
    const id = input.id?.trim() || randomUUID()
    const existing = this.db
      .prepare('SELECT id, kind, base_url, account_id, api_key_enc, custom_headers_enc FROM providers WHERE id = ?')
      .get(id) as
      | Pick<ProviderRow, 'id' | 'kind' | 'base_url' | 'account_id' | 'api_key_enc' | 'custom_headers_enc'>
      | undefined

    const baseUrl = input.baseUrl.trim().replace(/\/+$/, '')
    const accountId = input.accountId?.trim() || null
    const region = input.region?.trim() || null
    let sameOrigin = false
    if (existing) {
      try {
        sameOrigin =
          (!existing.base_url && !baseUrl) ||
          (Boolean(existing.base_url) && Boolean(baseUrl) && new URL(existing.base_url).origin === new URL(baseUrl).origin)
      } catch {
        // A legacy invalid URL cannot supply credentials to a new endpoint.
      }
      if (existing.base_url !== baseUrl || existing.kind !== input.kind || (existing.account_id ?? null) !== accountId) {
        this.db.prepare('DELETE FROM models WHERE provider_id = ?').run(id)
      }
    }

    const keys = normalizeApiKeyList(input.apiKey, input.apiKeys)
    const apiKeyEnc = keys.length > 0 ? this.vault.encryptApiKeys(keys) : sameOrigin ? existing?.api_key_enc ?? null : null

    let customHeadersEnc = sameOrigin ? existing?.custom_headers_enc ?? null : null
    if (input.customHeaders !== undefined) {
      const encrypted = this.vault.encryptHeaders(input.customHeaders)
      customHeadersEnc = encrypted || null
    }

    const modelId = input.modelId.trim()

    if (existing) {
      this.db
        .prepare(
          `UPDATE providers
           SET name = ?, kind = ?, base_url = ?, model_id = ?, account_id = ?, region = ?, enabled = ?, api_key_enc = ?, custom_headers_enc = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.name.trim(),
          input.kind,
          baseUrl,
          modelId,
          accountId,
          region,
          input.enabled ? 1 : 0,
          apiKeyEnc,
          customHeadersEnc,
          now,
          id,
        )
    } else {
      this.db
        .prepare(
          `INSERT INTO providers (id, name, kind, base_url, model_id, account_id, region, enabled, api_key_enc, custom_headers_enc, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name.trim(),
          input.kind,
          baseUrl,
          modelId,
          accountId,
          region,
          input.enabled ? 1 : 0,
          apiKeyEnc,
          customHeadersEnc,
          now,
          now,
        )
    }

    if (modelId) {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO models (id, provider_id, name, context_window, capabilities_json, is_manual, updated_at)
           VALUES (?, ?, ?, NULL, '{}', 1, ?)`,
        )
        .run(modelId, id, modelId, now)
    }

    const saved = this.db
      .prepare(
        `SELECT id, name, kind, base_url, model_id, account_id, region, enabled, api_key_enc, custom_headers_enc
         FROM providers WHERE id = ?`,
      )
      .get(id) as ProviderRow
    return this.mapProviderRow(saved)
  }

  deleteProvider(providerId: string): void {
    this.db.prepare('DELETE FROM providers WHERE id = ?').run(providerId)
  }

  updateProviderDefaultModel(providerId: string, modelId: string): void {
    this.db
      .prepare('UPDATE providers SET model_id = ?, updated_at = ? WHERE id = ?')
      .run(modelId.trim(), new Date().toISOString(), providerId)
  }

  private reassignProviderDefaultIfMissing(providerId: string, now: string): ProviderRecord {
    const row = this.db
      .prepare(
        `SELECT id, name, kind, base_url, model_id, account_id, region, enabled, api_key_enc, custom_headers_enc
         FROM providers WHERE id = ?`,
      )
      .get(providerId) as ProviderRow | undefined
    if (!row) {
      throw new Error('Provider not found.')
    }
    const remaining = this.db
      .prepare('SELECT id FROM models WHERE provider_id = ? ORDER BY name ASC')
      .all(providerId) as Array<{ id: string }>
    if (row.model_id && !remaining.some((item) => item.id === row.model_id)) {
      const replacement = remaining[0]?.id ?? ''
      this.db
        .prepare('UPDATE providers SET model_id = ?, updated_at = ? WHERE id = ?')
        .run(replacement, now, providerId)
      const updated = this.db
        .prepare(
          `SELECT id, name, kind, base_url, model_id, account_id, region, enabled, api_key_enc, custom_headers_enc
           FROM providers WHERE id = ?`,
        )
        .get(providerId) as ProviderRow
      return this.mapProviderRow(updated)
    }
    return this.mapProviderRow(row)
  }

  deleteProviderModel(providerId: string, modelId: string): { provider: ProviderRecord; models: ModelOption[] } {
    const cleanModelId = modelId.trim()
    if (!cleanModelId) throw new Error('Model ID is required.')
    const now = new Date().toISOString()
    const provider = this.db.transaction(() => {
      const exists = this.db.prepare('SELECT id FROM providers WHERE id = ?').get(providerId)
      if (!exists) throw new Error('Provider not found.')
      const info = this.db
        .prepare('DELETE FROM models WHERE provider_id = ? AND id = ?')
        .run(providerId, cleanModelId)
      if (info.changes === 0) {
        throw new Error(`Model "${cleanModelId}" not found on this provider.`)
      }
      return this.reassignProviderDefaultIfMissing(providerId, now)
    })()
    return {
      provider,
      models: this.listModels().filter((model) => model.providerId === providerId),
    }
  }

  setProviderModels(providerId: string, keepModelIds: string[]): { provider: ProviderRecord; models: ModelOption[] } {
    const keepSet = new Set(keepModelIds.map((id) => id.trim()).filter(Boolean))
    const now = new Date().toISOString()
    const provider = this.db.transaction(() => {
      const exists = this.db.prepare('SELECT id FROM providers WHERE id = ?').get(providerId)
      if (!exists) throw new Error('Provider not found.')
      const existing = this.db
        .prepare('SELECT id FROM models WHERE provider_id = ?')
        .all(providerId) as Array<{ id: string }>
      const del = this.db.prepare('DELETE FROM models WHERE provider_id = ? AND id = ?')
      for (const item of existing) {
        if (!keepSet.has(item.id)) {
          del.run(providerId, item.id)
        }
      }
      return this.reassignProviderDefaultIfMissing(providerId, now)
    })()
    return {
      provider,
      models: this.listModels().filter((model) => model.providerId === providerId),
    }
  }

  listModels(): ModelOption[] {
    const rows = this.db
      .prepare(
        `SELECT m.id, m.provider_id, m.name, m.context_window, m.capabilities_json
         FROM models m
         INNER JOIN providers p ON p.id = m.provider_id
         ORDER BY p.created_at ASC, m.name ASC`,
      )
      .all() as ModelRow[]

    return rows.map((row) => ({
      id: row.id,
      providerId: row.provider_id,
      name: row.name,
      contextWindow: row.context_window ?? undefined,
      capabilities: JSON.parse(row.capabilities_json) as ModelOption['capabilities'],
    }))
  }

  replaceDiscoveredModels(providerId: string, discovered: ModelOption[]): ModelOption[] {
    const now = new Date().toISOString()
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM models WHERE provider_id = ? AND is_manual = 0').run(providerId)
      const upsert = this.db.prepare(
        `INSERT INTO models (id, provider_id, name, context_window, capabilities_json, is_manual, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)
         ON CONFLICT(id, provider_id) DO UPDATE SET
           name = excluded.name,
           context_window = excluded.context_window,
           capabilities_json = excluded.capabilities_json,
           is_manual = models.is_manual,
           updated_at = excluded.updated_at`,
      )
      for (const model of discovered) {
        upsert.run(
          model.id,
          providerId,
          model.name,
          model.contextWindow ?? null,
          JSON.stringify(model.capabilities ?? {}),
          now,
        )
      }
    })
    tx()

    return this.listModels().filter((model) => model.providerId === providerId)
  }

  listConversations(): ConversationSummary[] {
    const rows = this.db
      .prepare(
        `SELECT id, title, provider_id, model_id, mode, intelligence, workspace_path, updated_at, pinned, archived, expert_id
         FROM conversations ORDER BY archived ASC, pinned DESC, updated_at DESC`,
      )
      .all() as ConversationRow[]
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      workspacePath: row.workspace_path ?? undefined,
      providerId: row.provider_id ?? undefined,
      modelId: row.model_id ?? undefined,
      mode: row.mode as ChatMode,
      intelligence: row.intelligence as IntelligenceLevel,
      updatedAt: row.updated_at,
      pinned: Boolean(row.pinned),
      archived: Boolean(row.archived),
      expertId: row.expert_id ?? undefined,
    }))
  }

  getConversation(conversationId: string): ConversationSummary | undefined {
    const row = this.db
      .prepare(
        `SELECT id, title, provider_id, model_id, mode, intelligence, workspace_path, updated_at, pinned, archived, expert_id
         FROM conversations WHERE id = ?`,
      )
      .get(conversationId) as ConversationRow | undefined
    if (!row) return undefined
    return {
      id: row.id,
      title: row.title,
      workspacePath: row.workspace_path ?? undefined,
      providerId: row.provider_id ?? undefined,
      modelId: row.model_id ?? undefined,
      mode: row.mode as ChatMode,
      intelligence: row.intelligence as IntelligenceLevel,
      updatedAt: row.updated_at,
      pinned: Boolean(row.pinned),
      archived: Boolean(row.archived),
      expertId: row.expert_id ?? undefined,
    }
  }

  createConversation(titleOrOptions?: string | CreateConversationOptions): ConversationSummary {
    const now = new Date().toISOString()
    const settings = this.getSettings()
    const id = randomUUID()
    // A new conversation starts without an inherited project. The workspace is
    // bound to a conversation only when the user explicitly opens a folder in
    // that session, so a fresh chat never leaks the previous project's paths or
    // instructions into its model input.
    const title = typeof titleOrOptions === 'object' && titleOrOptions !== null
      ? titleOrOptions.title?.trim() || 'New Chat'
      : (typeof titleOrOptions === 'string' && titleOrOptions.trim() ? titleOrOptions.trim() : 'New Chat')

    const workspacePath = typeof titleOrOptions === 'object' && titleOrOptions !== null
      ? (titleOrOptions.workspacePath ?? undefined)
      : undefined

    const summary: ConversationSummary = {
      id,
      title,
      providerId: settings.defaultProviderId,
      workspacePath,
      modelId: settings.defaultModelId,
      mode: settings.defaultMode ?? 'chat',
      intelligence: settings.defaultIntelligence,
      updatedAt: now,
    }
    this.db
      .prepare(
        `INSERT INTO conversations (id, title, provider_id, model_id, mode, intelligence, workspace_path, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        summary.id,
        summary.title,
        summary.providerId ?? null,
        summary.modelId ?? null,
        summary.mode,
        summary.intelligence,
        summary.workspacePath ?? null,
        now,
        now,
      )
    this.setActiveConversationId(summary.id)
    return summary
  }

  renameConversation(conversationId: string, title: string): void {
    const now = new Date().toISOString()
    this.db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(title.trim(), now, conversationId)
  }

  pinConversation(conversationId: string, pinned: boolean): void {
    this.db.prepare('UPDATE conversations SET pinned = ?, updated_at = ? WHERE id = ?').run(Number(pinned), new Date().toISOString(), conversationId)
  }

  archiveConversation(conversationId: string, archived: boolean): void {
    const wasActive = archived && this.getActiveConversationId() === conversationId
    this.db.prepare('UPDATE conversations SET archived = ?, updated_at = ? WHERE id = ?').run(Number(archived), new Date().toISOString(), conversationId)
    if (wasActive) this.setActiveConversationId(this.listConversations().find(item => !item.archived)?.id)
  }

  forkConversation(conversationId: string, fromMessageId?: string): ConversationSummary {
    const source = this.getConversation(conversationId)
    if (!source) throw new Error('Conversation not found.')
    const messages = this.db.prepare(`SELECT id, role, content, thinking_text, meta_json, attachments_json, status, created_at, rowid
      FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid`).all(conversationId) as Array<MessageRow & { rowid: number }>
    const limit = fromMessageId ? messages.findIndex(message => message.id === fromMessageId) : messages.length - 1
    if (fromMessageId && limit < 0) throw new Error('The selected message is no longer available.')
    const created = this.createConversation({ title: `Branch of ${source.title}`, workspacePath: source.workspacePath ?? null })
    this.db.prepare(`UPDATE conversations SET provider_id = ?, model_id = ?, mode = ?, intelligence = ?, expert_id = ? WHERE id = ?`)
      .run(source.providerId ?? null, source.modelId ?? null, source.mode, source.intelligence, source.expertId ?? null, created.id)
    const insert = this.db.prepare(`INSERT INTO messages (id, conversation_id, role, content, thinking_text, meta_json, attachments_json, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const imageRows = this.db.prepare('SELECT bytes FROM message_images WHERE message_id = ?')
    const insertImage = this.db.prepare('INSERT INTO message_images (id, message_id, bytes) VALUES (?, ?, ?)')
    this.db.transaction(() => {
      for (const message of messages.slice(0, limit + 1)) {
        const id = randomUUID()
        insert.run(id, created.id, message.role, message.content, message.thinking_text, message.meta_json, message.attachments_json, message.status, message.created_at)
        for (const image of imageRows.all(message.id) as Array<{ bytes: Uint8Array }>) insertImage.run(randomUUID(), id, image.bytes)
      }
    })()
    return { ...created, providerId: source.providerId, modelId: source.modelId, mode: source.mode, intelligence: source.intelligence, expertId: source.expertId }
  }

  listAgentMemories(query?: string): AgentMemoryItem[] {
    const rows = query?.trim()
      ? this.db.prepare(`SELECT * FROM agent_memories WHERE key LIKE ? OR value LIKE ? ORDER BY updated_at DESC LIMIT 100`).all(`%${query.trim()}%`, `%${query.trim()}%`)
      : this.db.prepare('SELECT * FROM agent_memories ORDER BY updated_at DESC LIMIT 100').all()
    return (rows as Array<Record<string, any>>).map(row => ({ id: row.id, key: row.key, value: row.value, category: row.category, confidence: row.confidence, sourceConversationId: row.source_conversation_id ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at }))
  }

  saveAgentMemory(item: { id?: string; key: string; value: string; category?: AgentMemoryItem['category']; confidence?: number; sourceConversationId?: string }): AgentMemoryItem {
    const now = new Date().toISOString()
    const id = item.id ?? randomUUID()
    this.db.prepare(`INSERT INTO agent_memories (id, key, value, category, confidence, source_conversation_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET key=excluded.key,value=excluded.value,category=excluded.category,confidence=excluded.confidence,source_conversation_id=excluded.source_conversation_id,updated_at=excluded.updated_at`)
      .run(id, item.key, item.value, item.category ?? 'fact', item.confidence ?? 1, item.sourceConversationId ?? null, now, now)
    return this.listAgentMemories().find(row => row.id === id)!
  }

  deleteAgentMemory(id: string): void { this.db.prepare('DELETE FROM agent_memories WHERE id = ?').run(id) }
  clearAgentMemories(): void { this.db.prepare('DELETE FROM agent_memories').run() }

  listTrajectoryEvents(conversationId: string, messageId?: string): TrajectoryEvent[] {
    const rows = this.db.prepare(`SELECT * FROM trajectory_events WHERE conversation_id = ? ${messageId ? 'AND message_id = ?' : ''} ORDER BY ts, step_seq`)
      .all(...(messageId ? [conversationId, messageId] : [conversationId])) as Array<Record<string, any>>
    return rows.map(row => ({ id: row.id, conversationId: row.conversation_id, messageId: row.message_id, stepSeq: row.step_seq, ts: row.ts, kind: row.kind, label: row.label, toolName: row.tool_name ?? undefined, args: row.args_json ? JSON.parse(row.args_json) : undefined, resultText: row.result_text ?? undefined, durationMs: row.duration_ms ?? undefined, ttftMs: row.ttft_ms ?? undefined, tokensPrompt: row.tokens_prompt ?? undefined, tokensCompletion: row.tokens_completion ?? undefined, tokensTotal: row.tokens_total ?? undefined, tokensPerSec: row.tokens_per_sec ?? undefined, status: row.status }))
  }
  clearTrajectory(conversationId: string): void { this.db.prepare('DELETE FROM trajectory_events WHERE conversation_id = ?').run(conversationId) }

  exportBackup(): object {
    const conversations = this.listConversations().map(conversation => ({
      ...conversation,
      messages: this.db.prepare(`SELECT id, role, content, thinking_text AS thinkingText, meta_json AS metaJson,
        attachments_json AS attachmentsJson, status, created_at AS createdAt FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid`)
        .all(conversation.id),
    }))
    return { format: 'lumas-backup', version: 1, createdAt: new Date().toISOString(), settings: this.getSettings(), conversations, memories: this.listAgentMemories() }
  }

  restoreBackup(value: unknown): void {
    if (!value || typeof value !== 'object') throw new Error('Invalid Lumas backup.')
    const backup = value as { format?: unknown; version?: unknown; settings?: unknown; conversations?: unknown; memories?: unknown }
    if (backup.format !== 'lumas-backup' || backup.version !== 1 || !Array.isArray(backup.conversations)) throw new Error('Unsupported Lumas backup format.')
    const conversations = backup.conversations as Array<Record<string, any>>
    const insertConversation = this.db.prepare(`INSERT OR IGNORE INTO conversations (id,title,provider_id,model_id,workspace_path,mode,intelligence,created_at,updated_at,pinned,archived,expert_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    const insertMessage = this.db.prepare(`INSERT OR IGNORE INTO messages (id,conversation_id,role,content,thinking_text,meta_json,attachments_json,status,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`)
    this.db.transaction(() => {
      for (const item of conversations) {
        if (typeof item.id !== 'string' || typeof item.title !== 'string' || !Array.isArray(item.messages)) continue
        insertConversation.run(item.id,item.title,item.providerId ?? null,item.modelId ?? null,item.workspacePath ?? null,item.mode ?? 'chat',item.intelligence ?? 'medium',item.createdAt ?? item.updatedAt ?? new Date().toISOString(),item.updatedAt ?? new Date().toISOString(),Number(Boolean(item.pinned)),Number(Boolean(item.archived)),item.expertId ?? null)
        for (const message of item.messages) {
          if (!message || typeof message.id !== 'string' || typeof message.content !== 'string' || !['user','assistant','system','tool'].includes(message.role)) continue
          insertMessage.run(message.id,item.id,message.role,message.content,message.thinkingText ?? null,message.metaJson ?? null,message.attachmentsJson ?? null,message.status ?? null,message.createdAt ?? new Date().toISOString())
        }
      }
    })()
    if (backup.settings && typeof backup.settings === 'object' && !Array.isArray(backup.settings)) this.saveSettings(backup.settings as Partial<AppSettings>)
    if (Array.isArray(backup.memories)) for (const memory of backup.memories) {
      if (memory && typeof memory.key === 'string' && typeof memory.value === 'string') this.saveAgentMemory(memory)
    }
  }

  getContextWindowBreakdown(conversationId: string): import('../../src/shared/contracts').ContextWindowBreakdown {
    const conversationTokens = this.getMessages(conversationId).reduce((total, message) => total + Math.ceil(message.content.length / 4) + Math.ceil((message.thinking?.length ?? 0) / 4), 0)
    const maxTokens = 128_000
    return { usedTokens: conversationTokens, maxTokens, usedPercent: Math.min(100, Math.round(conversationTokens / maxTokens * 100)), systemPromptTokens: 0, toolTokens: 0, skillsTokens: 0, conversationTokens, activeDraftTokens: 0 }
  }

  deleteConversation(conversationId: string): void {
    const wasActive = this.getActiveConversationId() === conversationId
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(conversationId)
    if (wasActive) {
      const next = this.listConversations()[0]
      this.setActiveConversationId(next?.id)
    }
  }

  clearConversations(): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM conversations').run()
      this.setActiveConversationId(undefined)
    })()
  }

  saveConversationSettings(
    conversationId: string,
    settings: { providerId: string; modelId: string; mode: ChatMode; intelligence: IntelligenceLevel; expertId?: string },
  ): void {
    const now = new Date().toISOString()
    this.db
      .prepare(
        `UPDATE conversations
         SET provider_id = ?, model_id = ?, mode = ?, intelligence = ?, expert_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(settings.providerId, settings.modelId, settings.mode, settings.intelligence, settings.expertId ?? null, now, conversationId)
  }

  getMessages(conversationId: string): ChatMessage[] {
    const rows = this.db.prepare(visibleMessagesSql + ' ORDER BY created_at ASC, rowid ASC')
      .all(conversationId) as MessageRow[]
    return this.decodeMessages(rows)
  }

  getConversationMessage(conversationId: string, messageId: string): ChatMessage | undefined {
    const row = this.db.prepare(visibleMessagesSql + ' AND id = ?').get(conversationId, messageId) as MessageRow | undefined
    return row && this.decodeMessages([row])[0]
  }

  getLatestUserMessage(conversationId: string): ChatMessage | undefined {
    const row = this.db.prepare(visibleMessagesSql + " AND role = 'user' ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(conversationId) as MessageRow | undefined
    return row && this.decodeMessages([row])[0]
  }

  getMessagesPage(conversationId: string, beforeId?: string, limit = 40): { messages: ChatMessage[]; hasMore: boolean } {
    const before = beforeId
      ? ' AND (created_at, rowid) < (SELECT created_at, rowid FROM messages WHERE conversation_id = ? AND id = ?)'
      : ''
    const params = beforeId ? [conversationId, conversationId, beforeId] : [conversationId]
    const rows = this.db.prepare(visibleMessagesSql + before + ' ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(...params, limit + 1) as MessageRow[]
    const hasMore = rows.length > limit
    if (hasMore) rows.pop()
    return { messages: this.decodeMessages(rows.reverse()), hasMore }
  }

  private decodeMessages(rows: MessageRow[]): ChatMessage[] {
    return rows.map((row) => {
      let meta: { steps?: ChatToolStep[]; timeline?: ChatTimelineItem[] } | undefined
      if (row.meta_json) {
        try {
          meta = JSON.parse(row.meta_json) as { steps?: ChatToolStep[]; timeline?: ChatTimelineItem[] }
        } catch {
          meta = undefined
        }
      }
      return {
        id: row.id,
        conversationId: row.conversation_id,
        role: row.role as ChatMessage['role'],
        content: row.content,
        thinking: row.thinking_text ?? undefined,
        steps: meta?.steps,
        timeline: meta?.timeline,
        attachments: row.attachments_json ? (JSON.parse(row.attachments_json) as Attachment[]) : undefined,
        status: (row.status as ChatMessage['status']) ?? undefined,
        createdAt: row.created_at,
      }
    })
  }

  saveUserMessageWithImages(message: ChatMessage, images: Array<{ id: string; bytes: Buffer }>): void {
    this.saveMessageWithImages(message, images)
  }

  saveMessageWithImages(message: ChatMessage, images: Array<{ id: string; bytes: Buffer }>): void {
    this.db.transaction(() => {
      this.saveMessage(message)
      const insert = this.db.prepare('INSERT OR IGNORE INTO message_images (id, message_id, bytes) VALUES (?, ?, ?)')
      for (const image of images) insert.run(image.id, message.id, image.bytes)
    })()
  }

  getMessageImage(id: string): Buffer | undefined {
    const row = this.db.prepare('SELECT bytes FROM message_images WHERE id = ?').get(id) as { bytes: Buffer } | undefined
    return row?.bytes
  }

  saveMessage(message: ChatMessage): ChatMessage {
    const metaPayload =
      (message.steps && message.steps.length > 0) || (message.timeline && message.timeline.length > 0)
        ? JSON.stringify({
            steps: message.steps ?? [],
            timeline: message.timeline ?? [],
          })
        : null

    this.db
      .prepare(
        `INSERT INTO messages (id, conversation_id, role, content, thinking_text, meta_json, attachments_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           content = excluded.content,
           thinking_text = excluded.thinking_text,
           meta_json = excluded.meta_json,
           status = excluded.status,
           attachments_json = excluded.attachments_json`,
      )
      .run(
        message.id,
        message.conversationId,
        message.role,
        message.content,
        message.thinking ? message.thinking : null,
        metaPayload,
        message.attachments ? JSON.stringify(message.attachments) : null,
        message.status ?? 'complete',
        message.createdAt,
      )

    this.db
      .prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
      .run(message.createdAt, message.conversationId)

    return message
  }

  appendAuditLog(entry: AuditLogInput): void {
    this.db
      .prepare(
        `INSERT INTO audit_logs (id, conversation_id, action_type, command_or_target, shell, cwd, sensitive, approved, exit_code, duration_ms, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        entry.conversationId ?? null,
        entry.actionType,
        entry.commandOrTarget,
        entry.shell ?? null,
        entry.cwd ?? null,
        entry.sensitive ? 1 : 0,
        entry.approved ? 1 : 0,
        entry.exitCode ?? null,
        entry.durationMs ?? null,
        entry.detail ? entry.detail.slice(0, 4000) : null,
        new Date().toISOString(),
      )
  }

  listRecentAuditLogs(limit = 50): AuditLogEntry[] {
    const rows = this.db
      .prepare(
        `SELECT id, action_type, command_or_target, sensitive, approved, exit_code, created_at
         FROM audit_logs ORDER BY created_at DESC LIMIT ?`,
      )
      .all(limit) as Array<{
      id: string
      action_type: string
      command_or_target: string
      sensitive: number
      approved: number
      exit_code: number | null
      created_at: string
    }>

    return rows.map((r) => ({
      id: r.id,
      actionType: r.action_type,
      commandOrTarget: r.command_or_target,
      sensitive: Boolean(r.sensitive),
      approved: Boolean(r.approved),
      exitCode: r.exit_code,
      createdAt: r.created_at,
    }))
  }

  recordUsage(input: {
    conversationId?: string
    providerId?: string
    providerName: string
    modelId: string
    promptTokens: number
    completionTokens: number
    totalTokens: number
    source: 'authoritative' | 'estimated'
    status: 'ok' | 'error'
    latencyMs?: number
    firstTokenMs?: number
  }): void {
    this.db
      .prepare(
        `INSERT INTO usage_records (
           id, conversation_id, provider_id, provider_name, model_id,
           prompt_tokens, completion_tokens, total_tokens,
           source, status, latency_ms, first_token_ms, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        input.conversationId ?? null,
        input.providerId ?? null,
        input.providerName,
        input.modelId,
        Math.max(0, Math.round(input.promptTokens)),
        Math.max(0, Math.round(input.completionTokens)),
        Math.max(0, Math.round(input.totalTokens)),
        input.source,
        input.status,
        input.latencyMs !== undefined ? Math.max(0, Math.round(input.latencyMs)) : null,
        input.firstTokenMs !== undefined ? Math.max(0, Math.round(input.firstTokenMs)) : null,
        new Date().toISOString(),
      )
  }

  clearUsageStats(): void {
    this.db.prepare('DELETE FROM usage_records').run()
  }

  private percentile95(values: number[]): number {
    if (values.length === 0) return 0
    const sorted = [...values].sort((a, b) => a - b)
    const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * 0.95))
    return sorted[idx] ?? 0
  }

  private formatLocalDateKey(date: Date): string {
    const y = date.getFullYear()
    const m = String(date.getMonth() + 1).padStart(2, '0')
    const d = String(date.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }

  getUsageStats(range: UsageTimeRange = 'rolling_24h'): UsageAndStatsSummary {
    const now = new Date()
    const nowMs = now.getTime()
    const hourAgoMs = nowMs - 3_600_000
    const dayAgoMs = nowMs - 86_400_000
    const weekAgoMs = nowMs - 7 * 86_400_000
    const monthAgoMs = nowMs - 30 * 86_400_000
    const todayStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()

    const periodStartMs =
      range === 'rolling_24h'
        ? dayAgoMs
        : range === 'today'
          ? todayStartMs
          : range === '7d'
            ? weekAgoMs
            : range === '30d'
              ? monthAgoMs
              : 0

    type UsageRow = {
      id: string
      conversation_id: string | null
      provider_id: string | null
      provider_name: string
      model_id: string
      prompt_tokens: number
      completion_tokens: number
      total_tokens: number
      source: string
      status: string
      latency_ms: number | null
      first_token_ms: number | null
      created_at: string
    }

    const rows = this.db
      .prepare('SELECT * FROM usage_records ORDER BY created_at DESC')
      .all() as UsageRow[]

    let currentHourTokens = 0
    let currentHourRequests = 0
    let rolling24hTokens = 0
    let rolling24hRequests = 0
    let last7dTokens = 0
    let last7dRequests = 0
    let lifetimeTokens = 0
    let lifetimePromptTokens = 0
    let lifetimeCompletionTokens = 0
    let lifetimeRequests = 0
    let lifetimeErrors = 0
    let authoritativeTokens = 0
    let estimatedTokens = 0

    let periodTokens = 0
    let periodPromptTokens = 0
    let periodCompletionTokens = 0
    let periodRequests = 0
    let periodErrors = 0

    const periodLatencies: number[] = []
    const periodFirstTokens: number[] = []
    const dayMap = new Map<string, { tokens: number; requests: number }>()
    const sessionTotals = new Map<string, number>()
    const modelCounts = new Map<string, number>()
    const periodModelMap = new Map<
      string,
      { modelId: string; providerName: string; requests: number; promptTokens: number; completionTokens: number; totalTokens: number; latSum: number; latCount: number }
    >()

    for (const row of rows) {
      const ts = new Date(row.created_at).getTime()
      const validTs = Number.isFinite(ts)
      const tokens = row.total_tokens || row.prompt_tokens + row.completion_tokens

      lifetimeTokens += tokens
      lifetimePromptTokens += row.prompt_tokens
      lifetimeCompletionTokens += row.completion_tokens
      lifetimeRequests += 1
      if (row.status === 'error') lifetimeErrors += 1
      if (row.source === 'authoritative') authoritativeTokens += tokens
      else estimatedTokens += tokens

      if (row.conversation_id) {
        sessionTotals.set(row.conversation_id, (sessionTotals.get(row.conversation_id) ?? 0) + tokens)
      }
      if (row.model_id) {
        modelCounts.set(row.model_id, (modelCounts.get(row.model_id) ?? 0) + 1)
      }

      if (validTs) {
        const localDay = this.formatLocalDateKey(new Date(ts))
        const existingDay = dayMap.get(localDay) ?? { tokens: 0, requests: 0 }
        existingDay.tokens += tokens
        existingDay.requests += 1
        dayMap.set(localDay, existingDay)

        if (ts >= hourAgoMs) {
          currentHourTokens += tokens
          currentHourRequests += 1
        }
        if (ts >= dayAgoMs) {
          rolling24hTokens += tokens
          rolling24hRequests += 1
        }
        if (ts >= weekAgoMs) {
          last7dTokens += tokens
          last7dRequests += 1
        }
      }

      if (!validTs || ts >= periodStartMs) {
        periodTokens += tokens
        periodPromptTokens += row.prompt_tokens
        periodCompletionTokens += row.completion_tokens
        periodRequests += 1
        if (row.status === 'error') periodErrors += 1
        if (typeof row.latency_ms === 'number' && row.latency_ms > 0) periodLatencies.push(row.latency_ms)
        if (typeof row.first_token_ms === 'number' && row.first_token_ms > 0) periodFirstTokens.push(row.first_token_ms)

        const key = `${row.provider_name}::${row.model_id}`
        const mEntry = periodModelMap.get(key) ?? {
          modelId: row.model_id || 'unknown',
          providerName: row.provider_name || 'Unknown',
          requests: 0,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          latSum: 0,
          latCount: 0,
        }
        mEntry.requests += 1
        mEntry.promptTokens += row.prompt_tokens
        mEntry.completionTokens += row.completion_tokens
        mEntry.totalTokens += tokens
        if (typeof row.latency_ms === 'number' && row.latency_ms > 0) {
          mEntry.latSum += row.latency_ms
          mEntry.latCount += 1
        }
        periodModelMap.set(key, mEntry)
      }
    }

    // Build 84-day (12 weeks) activity calendar ending today
    const dailyActivity: UsageDailyBucket[] = []
    for (let offset = 83; offset >= 0; offset--) {
      const dayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset)
      const key = this.formatLocalDateKey(dayDate)
      const found = dayMap.get(key)
      dailyActivity.push({ date: key, tokens: found?.tokens ?? 0, requests: found?.requests ?? 0 })
    }

    // Peak day & streaks across all recorded active days
    let peakDayTokens = 0
    let peakDayDate: string | undefined
    for (const [dateKey, info] of dayMap.entries()) {
      if (info.tokens > peakDayTokens) {
        peakDayTokens = info.tokens
        peakDayDate = dateKey
      }
    }

    const activeDayKeys = Array.from(dayMap.entries())
      .filter(([, info]) => info.requests > 0)
      .map(([k]) => k)
      .sort()
    let longestStreakDays = 0
    let runStreak = 0
    let prevDayMs: number | null = null
    for (const key of activeDayKeys) {
      const [y, m, d] = key.split('-').map(Number)
      const ms = new Date(y, m - 1, d).getTime()
      if (prevDayMs !== null && Math.round((ms - prevDayMs) / 86_400_000) === 1) {
        runStreak += 1
      } else {
        runStreak = 1
      }
      if (runStreak > longestStreakDays) longestStreakDays = runStreak
      prevDayMs = ms
    }

    let currentStreakDays = 0
    const activeSet = new Set(activeDayKeys)
    const todayKey = this.formatLocalDateKey(now)
    const yesterdayKey = this.formatLocalDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
    let probeOffset = activeSet.has(todayKey) ? 0 : activeSet.has(yesterdayKey) ? 1 : -1
    if (probeOffset >= 0) {
      while (true) {
        const key = this.formatLocalDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - probeOffset))
        if (!activeSet.has(key)) break
        currentStreakDays += 1
        probeOffset += 1
      }
    }

    let peakSessionTokens = 0
    for (const val of sessionTotals.values()) {
      if (val > peakSessionTokens) peakSessionTokens = val
    }

    let mostUsedModel: string | undefined
    let bestModelCount = 0
    for (const [mId, count] of modelCounts.entries()) {
      if (count > bestModelCount) {
        bestModelCount = count
        mostUsedModel = mId
      }
    }
    if (!mostUsedModel) {
      const convModel = this.db
        .prepare("SELECT model_id, COUNT(*) as cnt FROM conversations WHERE model_id IS NOT NULL AND model_id != '' GROUP BY model_id ORDER BY cnt DESC LIMIT 1")
        .get() as { model_id: string } | undefined
      mostUsedModel = convModel?.model_id
    }

    const totalChatsRow = this.db.prepare('SELECT COUNT(*) as cnt FROM conversations').get() as { cnt: number }

    const avgLatencyMs = periodLatencies.length
      ? Math.round(periodLatencies.reduce((a, b) => a + b, 0) / periodLatencies.length)
      : 0
    const avgFirstTokenMs = periodFirstTokens.length
      ? Math.round(periodFirstTokens.reduce((a, b) => a + b, 0) / periodFirstTokens.length)
      : 0

    const byModel: UsageModelBreakdown[] = Array.from(periodModelMap.values())
      .map((item) => ({
        modelId: item.modelId,
        providerName: item.providerName,
        requests: item.requests,
        promptTokens: item.promptTokens,
        completionTokens: item.completionTokens,
        totalTokens: item.totalTokens,
        avgLatencyMs: item.latCount ? Math.round(item.latSum / item.latCount) : 0,
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens)

    const recentRecords: UsageRecordItem[] = rows.slice(0, 60).map((row) => ({
      id: row.id,
      conversationId: row.conversation_id ?? undefined,
      providerId: row.provider_id ?? undefined,
      providerName: row.provider_name,
      modelId: row.model_id,
      promptTokens: row.prompt_tokens,
      completionTokens: row.completion_tokens,
      totalTokens: row.total_tokens,
      source: row.source === 'authoritative' ? 'authoritative' : 'estimated',
      status: row.status === 'error' ? 'error' : 'ok',
      latencyMs: row.latency_ms ?? undefined,
      firstTokenMs: row.first_token_ms ?? undefined,
      createdAt: row.created_at,
    }))

    return {
      range,
      sinceIso: rows[rows.length - 1]?.created_at,
      currentHourTokens,
      currentHourRequests,
      rolling24hTokens,
      rolling24hRequests,
      last7dTokens,
      last7dRequests,
      lifetimeTokens,
      lifetimePromptTokens,
      lifetimeCompletionTokens,
      lifetimeRequests,
      lifetimeErrors,
      authoritativeTokens,
      estimatedTokens,
      periodTokens,
      periodPromptTokens,
      periodCompletionTokens,
      periodRequests,
      periodErrors,
      avgLatencyMs,
      p95LatencyMs: this.percentile95(periodLatencies),
      avgFirstTokenMs,
      p95FirstTokenMs: this.percentile95(periodFirstTokens),
      peakDayTokens,
      peakDayDate,
      peakSessionTokens,
      currentStreakDays,
      longestStreakDays,
      mostUsedModel,
      totalChats: totalChatsRow.cnt,
      dailyActivity,
      byModel,
      recentRecords,
    }
  }

  getAboutDiagnostics(meta: {
    appVersion: string
    electronVersion: string
    nodeVersion: string
    chromeVersion: string
    platform: string
    arch: string
    startedAt: string
    dataDir: string
  }): AboutDiagnosticsInfo {
    const providersCount = (this.db.prepare('SELECT COUNT(*) as cnt FROM providers').get() as { cnt: number }).cnt
    const enabledProvidersCount = (this.db.prepare('SELECT COUNT(*) as cnt FROM providers WHERE enabled = 1').get() as { cnt: number }).cnt
    const modelsCount = (this.db.prepare('SELECT COUNT(*) as cnt FROM models').get() as { cnt: number }).cnt
    const conversationsCount = (this.db.prepare('SELECT COUNT(*) as cnt FROM conversations').get() as { cnt: number }).cnt

    const auditRows = this.db
      .prepare("SELECT approved, exit_code, duration_ms, created_at FROM audit_logs WHERE action_type NOT IN ('full_access_activation', 'autonomous_activation')")
      .all() as Array<{ approved: number; exit_code: number | null; duration_ms: number | null; created_at: string }>
    const toolDurations = auditRows.map((r) => r.duration_ms).filter((v): v is number => typeof v === 'number' && v >= 0)
    const failedToolCalls = auditRows.filter((r) => !r.approved || (r.exit_code !== null && r.exit_code !== 0)).length

    const usageRows = this.db
      .prepare('SELECT status, latency_ms, first_token_ms, created_at FROM usage_records ORDER BY created_at ASC')
      .all() as Array<{ status: string; latency_ms: number | null; first_token_ms: number | null; created_at: string }>
    const reqLatencies = usageRows.map((r) => r.latency_ms).filter((v): v is number => typeof v === 'number' && v >= 0)
    const reqFirstTokens = usageRows.map((r) => r.first_token_ms).filter((v): v is number => typeof v === 'number' && v >= 0)
    const failedRequests = usageRows.filter((r) => r.status === 'error').length

    const sinceIso = usageRows[0]?.created_at ?? auditRows[auditRows.length - 1]?.created_at

    return {
      ...meta,
      providersCount,
      enabledProvidersCount,
      modelsCount,
      conversationsCount,
      totalToolCalls: auditRows.length,
      failedToolCalls,
      avgToolDurationMs: toolDurations.length ? Math.round(toolDurations.reduce((a, b) => a + b, 0) / toolDurations.length) : 0,
      p95ToolDurationMs: this.percentile95(toolDurations),
      totalRequests: usageRows.length,
      failedRequests,
      avgLatencyMs: reqLatencies.length ? Math.round(reqLatencies.reduce((a, b) => a + b, 0) / reqLatencies.length) : 0,
      p95LatencyMs: this.percentile95(reqLatencies),
      avgFirstTokenMs: reqFirstTokens.length ? Math.round(reqFirstTokens.reduce((a, b) => a + b, 0) / reqFirstTokens.length) : 0,
      p95FirstTokenMs: this.percentile95(reqFirstTokens),
      sinceIso,
    }
  }
}
