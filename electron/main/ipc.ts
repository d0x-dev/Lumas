import { BrowserWindow, app, type IpcMain, type IpcMainInvokeEvent, dialog, shell } from 'electron'
import { realpathSync, statSync } from 'node:fs'
import { extname } from 'node:path'
import { AttachmentDrafts } from './attachments'
import { pluginConnectSchema } from './plugin-accounts'
import { ATTACHMENT_LIMITS } from '../../src/shared/contracts'
import { z } from 'zod'
import {
  AGENT_SKILL_IDS,
  MCP_LIMITS,
  PROVIDER_PRESETS,
  SKILL_LIMITS,
  type McpServerConfig,
} from '../../src/shared/contracts'
import type {
  AppSettings,
  Attachment,
  ChatEvent,
  ChatMessage,
  InitialData,
  ProviderInput,
  ProviderInspection,
  ProviderKind,
  ProviderSaveResult,
} from '../../src/shared/contracts'
import type { DecryptedProvider, LumasDatabase } from './db'
import type { AgentOrchestrator } from './orchestrator'
import {
  choosePreferredChatModelId,
  composeProviderBaseUrl,
  detectAndSyncLocalProviders,
  discoverModelsForProvider,
  testProviderChatEndpoint,
  testProviderConnectionWithModels,
  validateHttpUrl,
} from './providers/adapters'
import { getProviderPreset } from './providers/catalog'
import { WorkspaceBrowser } from './workspace-browser'
import { getBridgeMessages, getBridgeStatus, sendBridgeMessage, validateBridgeUrl } from './bridge-client'
import type { McpManager } from './mcp-manager'
import { fetchSkillAndMcpFromUrl, upsertMcpServerInDb, upsertSkillInDb } from './skill-installer'
import { normalizeApiKeyList, sanitizeCustomHeaders } from './vault'
import { readWorkspaceFileForReview } from './workspace-tools'
import { DEFAULT_UPDATE_REPO, type AppUpdater } from './updater'
import { speechService } from './speech'
import { VoiceAgent } from './voice-agent'

const ProviderKindSchema = z.enum(
  PROVIDER_PRESETS.map((preset) => preset.kind) as [ProviderKind, ...ProviderKind[]],
)

const FallbackModelRefSchema = z.object({
  providerId: z.string().trim().min(1).max(128),
  modelId: z.string().trim().min(1).max(256),
  apiKeyIndex: z.number().int().min(0).max(32).optional(),
})

const ChatModeSchema = z.enum(['chat', 'agent', 'autonomous', 'full_access'])
const IntelligenceLevelSchema = z.enum(['low', 'medium', 'high', 'ultra'])
const NonEmptyIdSchema = z.string().trim().min(1).max(128)
const WorkspacePathSchema = z.string().min(1).max(32_767)

const AttachmentSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1).max(260),
  path: z.string().max(32_767).optional(),
  mimeType: z.string().min(1).max(128),
  size: z.number().int().nonnegative(),
})

const CreateConversationOptionsSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  workspacePath: WorkspacePathSchema.nullable().optional(),
}).optional()

const SaveConversationSettingsSchema = z.object({
  providerId: NonEmptyIdSchema,
  modelId: z.string().trim().min(1).max(256),
  mode: ChatModeSchema,
  intelligence: IntelligenceLevelSchema,
  expertId: z.string().trim().min(1).max(128).optional(),
})

const SendMessageSchema = z
  .object({
    conversationId: NonEmptyIdSchema,
    content: z.string().max(200_000),
    providerId: NonEmptyIdSchema,
    modelId: z.string().trim().min(1).max(256),
    mode: ChatModeSchema,
    intelligence: IntelligenceLevelSchema,
    attachments: z.array(AttachmentSchema).max(20),
  })
  .refine((val) => val.content.trim().length > 0 || val.attachments.length > 0, {
    message: 'Message content or at least one attachment is required',
  })

const ProviderInputSchema = z.object({
  id: z.string().trim().min(1).max(128).optional(),
  name: z.string().trim().min(1).max(120),
  kind: ProviderKindSchema,
  baseUrl: z.string().trim().min(1).max(512),
  modelId: z.string().trim().max(256),
  apiKey: z.string().max(16384).optional(),
  apiKeys: z.array(z.string().max(4096)).max(32).optional(),
  accountId: z.string().trim().max(256).optional(),
  region: z.string().trim().max(128).optional(),
  customHeaders: z.record(z.string().min(1).max(128), z.string().max(4096)).optional(),
  keepModelIds: z.array(z.string().trim().min(1).max(256)).max(5000).optional(),
  enabled: z.boolean(),
})

const AppSettingsPatchSchema = z.object({
  theme: z.enum(['dark', 'light', 'system']).optional(),
  sendOnEnter: z.boolean().optional(),
  streamResponses: z.boolean().optional(),
  notifications: z.boolean().optional(),
  confirmDestructiveActions: z.boolean().optional(),
  queueMode: z.enum(['after_completion', 'instantly']).optional(),
  profileName: z.string().trim().max(80).optional(),
  profileHandle: z.string().trim().max(60).optional(),
  profileBio: z.string().trim().max(240).optional(),
  profileColor: z.string().trim().max(32).optional(),
  compactMode: z.boolean().optional(),
  fontSize: z.enum(['small', 'normal', 'large']).optional(),
  defaultMode: ChatModeSchema.optional(),
  rememberContext: z.boolean().optional(),
  enabledSkills: z.array(z.enum(AGENT_SKILL_IDS)).max(AGENT_SKILL_IDS.length)
    .transform(values => [...new Set(values)]).optional(),
  customSkills: z.array(z.object({
    id: NonEmptyIdSchema,
    name: z.string().trim().min(1).max(SKILL_LIMITS.name),
    description: z.string().trim().max(SKILL_LIMITS.description),
    instructions: z.string().trim().min(1).max(SKILL_LIMITS.instructions),
    enabled: z.boolean(),
    scope: z.enum(['global', 'workspace']).optional(),
    workspacePath: WorkspacePathSchema.optional(),
    sourceUrl: z.string().trim().max(1024).optional(),
  }).strict()).max(SKILL_LIMITS.count)
    .refine(items => new Set(items.map(item => item.id)).size === items.length, 'Skill IDs must be unique.')
    .refine(items => items.reduce((total, item) => total + (item.enabled ? item.instructions.length : 0), 0) <= SKILL_LIMITS.activeText,
      'Enabled skill instructions exceed the 64,000-character budget. Disable a skill or shorten its instructions.').optional(),
  mcpServers: z.array(z.object({
    id: NonEmptyIdSchema,
    name: z.string().trim().min(1).max(80),
    transport: z.enum(['stdio', 'http']),
    auth: z.enum(['browser', 'bearer']).optional(),
    command: z.string().trim().max(512).optional(),
    args: z.array(z.string().max(1024)).max(64).optional(),
    env: z.record(z.string().max(256), z.string().max(4096)).optional(),
    cwd: z.string().trim().max(512).optional(),
    url: z.string().trim().max(1024).optional(),
    headers: z.record(z.string().max(256), z.string().max(4096)).optional(),
    enabled: z.boolean(),
    sourceUrl: z.string().trim().max(1024).optional(),
    installedAt: z.string().max(100).optional(),
  }).strict()).max(MCP_LIMITS.count)
    .refine(items => new Set(items.map(item => item.id)).size === items.length, 'MCP server IDs must be unique.').optional(),
  favoriteModels: z.array(z.string().min(1).max(1024)).max(256)
    .transform(values => [...new Set(values)]).optional(),
  workflows: z.array(z.object({
    id: NonEmptyIdSchema,
    name: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(16_000),
  })).max(32).refine(items => new Set(items.map(item => item.id)).size === items.length, 'Workflow IDs must be unique').optional(),
  recentWorkspaces: z.array(WorkspacePathSchema).max(12).optional(),
  defaultProviderId: z.string().trim().max(128).optional(),
  defaultModelId: z.string().trim().max(256).optional(),
  defaultIntelligence: IntelligenceLevelSchema.optional(),
  fallbackModels: z.array(FallbackModelRefSchema).max(16).optional(),
  maxRetries: z.number().int().min(0).max(9).optional(),
  maxConcurrency: z.number().int().min(1).max(16).optional(),
  workspacePath: WorkspacePathSchema.optional(),
  globalInstructions: z.string().max(32_000).optional(),
  bridgeUrl: z.string().trim().min(1).max(512).optional(),
  autoCheckUpdates: z.boolean().optional(),
  browserNetworkTools: z.boolean().optional(),
}).strict()

const RespondApprovalSchema = z.object({
  requestId: NonEmptyIdSchema,
  approved: z.boolean(),
  editedCommand: z.string().max(32_000).optional(),
})

const MIME_BY_EXT: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.csv': 'text/csv',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.js': 'text/javascript',
  '.py': 'text/x-python',
}

function assertTrustedSender(
  event: IpcMainInvokeEvent,
  getWindow: () => BrowserWindow | null,
): void {
  const win = getWindow()
  if (!win || event.sender !== win.webContents) {
    throw new Error('Unauthorized IPC sender')
  }
  const frameUrl = event.senderFrame?.url || ''
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    const devOrigin = new URL(devUrl).origin
    if (frameUrl.startsWith(devOrigin)) return
  }
  if (frameUrl.startsWith('lumas://app/') || frameUrl.startsWith('file://')) return
  throw new Error('Untrusted renderer origin')
}

const PROCESS_STARTED_AT = new Date().toISOString()

export function registerIpcHandlers(
  ipcMain: IpcMain,
  db: LumasDatabase,
  orchestrator: AgentOrchestrator,
  getWindow: () => BrowserWindow | null,
  onThemeChanged?: (theme: AppSettings['theme']) => void,
  getSharedBrowser?: () => WorkspaceBrowser | undefined,
  mcpManager?: McpManager,
  updater?: AppUpdater,
): () => void {
  const handle = <Args extends unknown[], Result>(
    channel: string,
    fn: (...args: Args) => Promise<Result> | Result,
  ) => {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      assertTrustedSender(event, getWindow)
      return await fn(...(args as Args))
    })
  }

  handle('lumas:plugins:list', () => db.listPluginAccounts())
  handle('lumas:plugins:openCodex', async (rawId: unknown, rawMarket: unknown) => {
    const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/)
    const id = slug.parse(rawId)
    const market = slug.parse(rawMarket)
    await shell.openExternal(`codex://plugins/${id}@${market}`)
  })
  handle('lumas:plugins:connect', (input: unknown) => orchestrator.pluginAccounts.connect(pluginConnectSchema.parse(input)))
  handle('lumas:plugins:cancel', () => orchestrator.pluginAccounts.cancelConnect())
  handle('lumas:plugins:enable', (id: unknown, enabled: unknown) => db.setPluginAccountEnabled(z.string().uuid().parse(id), z.boolean().parse(enabled)))
  handle('lumas:plugins:disconnect', (id: unknown) => db.deletePluginAccount(z.string().uuid().parse(id)))
  handle('lumas:plugins:test', (id: unknown) => orchestrator.pluginAccounts.test(z.string().uuid().parse(id)))

  let browser: WorkspaceBrowser | undefined
  function workspaceBrowser() {
    if (getSharedBrowser) {
      const shared = getSharedBrowser()
      if (shared) return shared
    }
    const win = getWindow()
    if (!win || win.isDestroyed()) throw new Error('The workspace window has closed.')
    if (browser?.window !== win) browser = new WorkspaceBrowser(win)
    return browser
  }
  const viewport = z.object({
    x: z.number().finite(), y: z.number().finite(),
    width: z.number().finite().nonnegative(), height: z.number().finite().nonnegative(),
  }).strict().nullable()
  handle('lumas:browser:state', () => workspaceBrowser().state())
  handle('lumas:browser:capture', () => workspaceBrowser().capture())
  handle('lumas:browser:viewport', (bounds: unknown) => workspaceBrowser().setViewport(viewport.parse(bounds)))
  handle('lumas:browser:navigate', (address: unknown) => workspaceBrowser().navigate(z.string().trim().min(1).max(8192).parse(address)))
  handle('lumas:browser:command', (command: unknown) => workspaceBrowser().command(z.enum(['back', 'forward', 'reload', 'stop']).parse(command)))
  handle('lumas:browser:setControl', (mode: unknown) => workspaceBrowser().setControlMode(z.enum(['agent', 'user']).parse(mode)))
  handle('lumas:browser:setPopout', (open: unknown) => workspaceBrowser().setPopout(z.boolean().parse(open)))
  handle('lumas:browser:netGetRequests', (rawScope?: unknown) => {
    const scope = z.enum(['current', 'all']).optional().parse(rawScope) ?? 'current'
    return workspaceBrowser().getNetRequests(scope)
  })
  handle('lumas:browser:netClear', () => workspaceBrowser().clearNetRequests())
  handle('lumas:browser:netGetBody', (requestId: unknown, direction: unknown) =>
    workspaceBrowser().getNetBody(NonEmptyIdSchema.parse(requestId), z.enum(['request', 'response']).parse(direction)),
  )
  handle('lumas:browser:netSave', (format: unknown) =>
    workspaceBrowser().saveNetRequests(z.enum(['json', 'har']).optional().parse(format)),
  )
  handle('lumas:browser:netGetAutoSavePath', () => workspaceBrowser().getAutoSavePath())
  handle('lumas:browser:netReplay', (requestId: unknown) =>
    workspaceBrowser().replayNetRequest(NonEmptyIdSchema.parse(requestId)),
  )
  handle('lumas:browser:setElementPicker', (active: unknown) =>
    workspaceBrowser().setElementPicker(z.boolean().parse(active)),
  )

  handle('lumas:getInitialData', (): InitialData => {
    const conversations = db.listConversations()
    const activeConversationId = db.getActiveConversationId() ?? conversations[0]?.id
    return {
      conversations,
      providers: db.listProviders(),
      models: db.listModels(),
      settings: db.getSettings(),
      activeConversationId,
      activeBackgroundTasks: orchestrator.getAllLiveBackgroundSteps(),
    }
  })

  function withLiveMessages(conversationId: string, saved: ChatMessage[], includeNew: boolean) {
    const liveBg = orchestrator.getLiveBackgroundSteps(conversationId)
    const withBg = liveBg.length
      ? saved.map((msg) => {
          const updates = liveBg.filter((entry) => entry.messageId === msg.id)
          if (!updates.length) return msg
          const steps = (msg.steps || []).map((step) => {
            const liveStep = updates.find((u) => u.step.id === step.id)?.step
            return liveStep ?? step
          })
          return { ...msg, steps }
        })
      : saved
    const live = orchestrator.getLiveMessage(conversationId)
    if (live) {
      const idx = withBg.findIndex((msg) => msg.id === live.id)
      if (idx >= 0) {
        return withBg.map((msg, i) => (i === idx ? live : msg))
      }
      if (includeNew) return [...withBg, live]
    }
    return withBg
  }

  handle('lumas:getMessages', (rawId: unknown) => {
    const conversationId = NonEmptyIdSchema.parse(rawId)
    return withLiveMessages(conversationId, db.getMessages(conversationId), true)
  })

  handle('lumas:getMessagesPage', (rawId: unknown, rawBefore?: unknown) => {
    const conversationId = NonEmptyIdSchema.parse(rawId)
    const beforeId = NonEmptyIdSchema.optional().parse(rawBefore)
    const page = db.getMessagesPage(conversationId, beforeId)
    return { ...page, messages: withLiveMessages(conversationId, page.messages, !beforeId) }
  })

  handle('lumas:createConversation', (rawOptions?: unknown) => {
    const options = CreateConversationOptionsSchema.parse(rawOptions)
    if (options && 'workspacePath' in options) {
      const requested = options.workspacePath
      if (requested === null) {
        return db.createConversation({ title: options.title, workspacePath: null })
      }
      if (typeof requested === 'string') {
        const settings = db.getSettings()
        const allowedRoots = [settings.workspacePath, ...(settings.recentWorkspaces ?? [])].filter(
          (p): p is string => Boolean(p),
        )
        const norm = (value: string) => {
          const trimmed = value.trim().replace(/[\\/]+$/, '')
          return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed
        }
        const targetKey = norm(requested)
        const matched = allowedRoots.find((root) => norm(root) === targetKey)
        if (!matched) {
          throw new Error('Choose a project folder via Open project first.')
        }
        if (!statSync(matched, { throwIfNoEntry: false })?.isDirectory()) {
          throw new Error('This workspace folder is unavailable.')
        }
        return db.createConversation({ title: options.title, workspacePath: matched })
      }
      return db.createConversation(options)
    }
    return db.createConversation(options)
  })

  handle('lumas:selectConversation', (rawId: unknown) => {
    const conversationId = NonEmptyIdSchema.parse(rawId)
    if (!db.getConversation(conversationId)) {
      throw new Error(`Conversation not found: ${conversationId}`)
    }
    db.setActiveConversationId(conversationId)
  })

  handle('lumas:renameConversation', (rawId: unknown, rawTitle: unknown) => {
    const conversationId = NonEmptyIdSchema.parse(rawId)
    const title = z.string().trim().min(1).max(160).parse(rawTitle)
    db.renameConversation(conversationId, title)
  })

  handle('lumas:deleteConversation', (rawId: unknown) => {
    const conversationId = NonEmptyIdSchema.parse(rawId)
    orchestrator.forgetConversation(conversationId)
    db.deleteConversation(conversationId)
  })

  handle('lumas:archiveConversation', (rawId: unknown, rawArchived: unknown) => {
    const conversationId = NonEmptyIdSchema.parse(rawId)
    const archived = z.boolean().parse(rawArchived)
    db.archiveConversation(conversationId, archived)
  })

  handle('lumas:clearConversations', () => {
    for (const conversation of db.listConversations()) orchestrator.forgetConversation(conversation.id)
    db.clearConversations()
  })

  handle('lumas:saveConversationSettings', (rawId: unknown, rawSettings: unknown) => {
    const conversationId = NonEmptyIdSchema.parse(rawId)
    const settings = SaveConversationSettingsSchema.parse(rawSettings)
    db.saveConversationSettings(conversationId, settings)
  })

  handle('lumas:sendMessage', async (rawInput: unknown) => {
    const input = SendMessageSchema.parse(rawInput)
    await orchestrator.runMessage({ ...input, attachments: attachmentDrafts.resolve(input.attachments) })
  })

  handle('lumas:cancelGeneration', (rawId: unknown) => {
    const conversationId = NonEmptyIdSchema.parse(rawId)
    orchestrator.cancelGeneration(conversationId)
  })

  handle('lumas:stopBackgroundCommand', (rawPid: unknown) => {
    const pid = z.number().int().positive().parse(rawPid)
    return voiceAgent?.stopBackgroundCommand(pid) || orchestrator.stopBackgroundCommand(pid)
  })

  handle('lumas:getBackgroundTasks', () => {
    return db.listBackgroundTasks()
  })

  handle('lumas:clearBackgroundTask', (rawPid: unknown) => {
    const pid = z.number().int().positive().parse(rawPid)
    db.deleteBackgroundTask(pid)
    return { ok: true }
  })

  handle('lumas:respondToApproval', (rawRequestId: unknown, rawApproved: unknown, rawEdited: unknown) => {
    const parsed = RespondApprovalSchema.parse({
      requestId: rawRequestId,
      approved: rawApproved,
      editedCommand: rawEdited,
    })
    orchestrator.respondToApproval(parsed.requestId, parsed.approved, parsed.editedCommand)
  })

  function resolveProviderDraft(input: ProviderInput): DecryptedProvider {
    const composedUrl = composeProviderBaseUrl(input.kind, input.baseUrl, input.accountId, input.region)
    const baseUrl = validateHttpUrl(composedUrl)
    const saved = input.id ? db.listProviders().find(provider => provider.id === input.id) : undefined
    if (input.id && !saved) throw new Error('Provider no longer exists.')
    const existing = saved && URL.canParse(saved.baseUrl) && new URL(saved.baseUrl).origin === new URL(baseUrl).origin
      ? db.getDecryptedProvider(saved.id)
      : undefined
    const inputKeys = normalizeApiKeyList(input.apiKey, input.apiKeys)
    const resolvedKeys = inputKeys.length > 0 ? inputKeys : existing?.apiKeys ?? (existing?.apiKey ? [existing.apiKey] : [])
    const apiKey = resolvedKeys[0]
    const customHeaders = input.customHeaders === undefined
      ? existing?.customHeaders ?? {}
      : sanitizeCustomHeaders(input.customHeaders)
    return {
      record: {
        ...input,
        id: input.id || 'inspect-preview',
        baseUrl,
        accountId: input.accountId?.trim() || undefined,
        region: input.region?.trim() || undefined,
        apiKeyCount: resolvedKeys.length,
        hasApiKey: resolvedKeys.length > 0,
        hasCustomHeaders: Object.keys(customHeaders).length > 0,
      },
      apiKey,
      apiKeys: resolvedKeys,
      customHeaders,
    }
  }

  async function inspectModelCatalog(provider: DecryptedProvider): Promise<Pick<ProviderInspection, 'models' | 'catalogError'>> {
    const preset = getProviderPreset(provider.record.kind)
    if (preset.requiresApiKey && !provider.apiKey) {
      return { models: [], catalogError: preset.label + ' requires an API key.' }
    }
    try {
      const models = await discoverModelsForProvider(provider, AbortSignal.timeout(10_000))
      return { models: [...new Map(models.map(model => [model.id, model])).values()] }
    } catch (error) {
      return { models: [], catalogError: error instanceof Error ? error.message : 'Model discovery failed.' }
    }
  }

  handle('lumas:saveProvider', async (rawInput: unknown): Promise<ProviderSaveResult> => {
    const input = ProviderInputSchema.parse(rawInput) as ProviderInput
    const draft = resolveProviderDraft(input)
    const { models: rawDiscoveredModels, catalogError } = await inspectModelCatalog(draft)
    const keepSet = input.keepModelIds?.length ? new Set(input.keepModelIds) : null
    const filteredModels = keepSet ? rawDiscoveredModels.filter((model) => keepSet.has(model.id)) : rawDiscoveredModels
    const models = filteredModels.length > 0 ? filteredModels : rawDiscoveredModels
    if (input.id && !db.listProviders().some(provider => provider.id === input.id)) {
      throw new Error('Provider no longer exists.')
    }
    const candidates = input.modelId
      ? [input.modelId]
      : Array.from(new Set([
          choosePreferredChatModelId(models),
          ...models.filter(m => /:free\b|\(free\)/i.test(m.id)).slice(0, 3).map(m => m.id),
          ...models.slice(0, 2).map(m => m.id),
        ].filter((id): id is string => Boolean(id))))
    let modelId = candidates[0] || ''
    if (!modelId) {
      throw new Error(catalogError || 'No models were discovered. Enter a model ID and discover or test it before saving this provider.')
    }
    let chatCheck = await testProviderChatEndpoint(draft, modelId)
    if (!chatCheck.ok && !input.modelId && candidates.length > 1) {
      for (const candidate of candidates.slice(1)) {
        const nextCheck = await testProviderChatEndpoint(draft, candidate)
        if (nextCheck.ok) {
          modelId = candidate
          chatCheck = nextCheck
          break
        }
      }
    }
    const catalogValid = !catalogError && models.length > 0
    if (!chatCheck.ok && !catalogValid) {
      throw new Error(`Provider is not ready to add. ${chatCheck.message}`)
    }
    const provider = db.saveProvider({ ...input, baseUrl: draft.record.baseUrl, modelId }, catalogError ? undefined : models)
    return {
      provider,
      models: db.listModels().filter(model => model.providerId === provider.id),
      catalogError,
      warning: !chatCheck.ok ? `${chatCheck.message} (Saved ${models.length} discovered models; choose a free or funded model to chat.)` : undefined,
    }
  })

  handle('lumas:inspectProvider', async (rawInput: unknown, rawTestChat: unknown): Promise<ProviderInspection> => {
    const input = ProviderInputSchema.parse(rawInput) as ProviderInput
    const testChat = z.boolean().optional().parse(rawTestChat)
    const draft = resolveProviderDraft(input)
    const { models, catalogError } = await inspectModelCatalog(draft)
    if (!testChat) return { models, catalogError }
    const candidates = input.modelId
      ? [input.modelId]
      : Array.from(new Set([
          choosePreferredChatModelId(models),
          ...models.filter(m => /:free\b|\(free\)/i.test(m.id)).slice(0, 3).map(m => m.id),
          ...models.slice(0, 2).map(m => m.id),
        ].filter((id): id is string => Boolean(id))))
    if (!candidates.length) {
      return { models, catalogError, chat: { ok: false, message: 'Choose or enter a model ID to test chat.' } }
    }
    let chat = await testProviderChatEndpoint(draft, candidates[0])
    if (!chat.ok && !input.modelId && candidates.length > 1) {
      for (const candidate of candidates.slice(1)) {
        const nextCheck = await testProviderChatEndpoint(draft, candidate)
        if (nextCheck.ok) {
          chat = nextCheck
          break
        }
      }
    }
    return { models, catalogError, chat }
  })

  handle('lumas:deleteProvider', (rawProviderId: unknown) => {
    const providerId = NonEmptyIdSchema.parse(rawProviderId)
    db.deleteProvider(providerId)
  })

  handle('lumas:deleteProviderModel', (rawProviderId: unknown, rawModelId: unknown) => {
    const providerId = NonEmptyIdSchema.parse(rawProviderId)
    const modelId = z.string().trim().min(1).max(256).parse(rawModelId)
    return db.deleteProviderModel(providerId, modelId)
  })

  handle('lumas:setProviderModels', (rawProviderId: unknown, rawModelIds: unknown) => {
    const providerId = NonEmptyIdSchema.parse(rawProviderId)
    const modelIds = z.array(z.string().trim().min(1).max(256)).max(5000).parse(rawModelIds)
    return db.setProviderModels(providerId, modelIds)
  })

  handle('lumas:testProvider', async (rawProviderId: unknown) => {
    const providerId = NonEmptyIdSchema.parse(rawProviderId)
    const provider = db.getDecryptedProvider(providerId)
    if (!provider) {
      return { ok: false, message: 'Provider not found' }
    }
    const result = await testProviderConnectionWithModels(provider)
    if (result.models && result.models.length > 0) {
      db.replaceDiscoveredModels(providerId, result.models)
      if (!provider.record.modelId) {
        const preferred = choosePreferredChatModelId(result.models)
        if (preferred) db.updateProviderDefaultModel(providerId, preferred)
      }
    }
    return { ok: result.ok, message: result.message }
  })

  handle('lumas:detectLocalProviders', () => detectAndSyncLocalProviders(db))

  handle('lumas:discoverModels', async (rawProviderId: unknown) => {
    const providerId = NonEmptyIdSchema.parse(rawProviderId)
    const provider = db.getDecryptedProvider(providerId)
    if (!provider) {
      throw new Error('Provider not found')
    }
    const discovered = await discoverModelsForProvider(provider)
    const stored = db.replaceDiscoveredModels(providerId, discovered)
    if (!provider.record.modelId && stored.length > 0) {
      const preferred = choosePreferredChatModelId(stored)
      if (preferred) db.updateProviderDefaultModel(providerId, preferred)
    }
    return stored
  })

  const attachmentDrafts = new AttachmentDrafts()

  handle('lumas:importImage', (rawName: unknown, rawBytes: unknown) => {
    const name = z.string().trim().min(1).max(260).parse(rawName)
    if (!(rawBytes instanceof Uint8Array)) throw new Error('Choose an image file or paste image data.')
    return attachmentDrafts.importImage(name, rawBytes)
  })

  handle('lumas:getAttachmentImage', (rawId: unknown) => {
    const id = z.string().uuid().parse(rawId)
    return attachmentDrafts.image(id) ?? orchestrator.getLiveImage(id) ?? db.getMessageImage(id) ?? null
  })

  handle('lumas:readWorkspaceFile', (rawPath: unknown, rawConversationId?: unknown) => {
    const filePath = z.string().trim().min(1).max(1024).parse(rawPath)
    const conversationId = rawConversationId === undefined ? undefined : NonEmptyIdSchema.parse(rawConversationId)
    const settings = db.getSettings()
    const conversation = conversationId ? db.getConversation(conversationId) : undefined
    if (conversationId && !conversation) {
      throw new Error(`Conversation not found: ${conversationId}`)
    }
    const workspaceRoot = conversation ? conversation.workspacePath : settings.workspacePath
    const effectiveMode = conversation?.mode ?? settings.defaultMode ?? 'chat'
    return readWorkspaceFileForReview(workspaceRoot, filePath, effectiveMode === 'full_access')
  })

  handle('lumas:pickAttachments', async (rawImagesOnly?: unknown): Promise<Attachment[]> => {
    const imagesOnly = z.boolean().optional().parse(rawImagesOnly)
    const win = getWindow()
    const options: Electron.OpenDialogOptions = {
      title: imagesOnly ? 'Attach images' : 'Attach files',
      properties: ['openFile', 'multiSelections'],
      filters: imagesOnly ? [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }] : [
        {
          name: 'Supported files',
          extensions: ['txt', 'md', 'json', 'xml', 'csv', 'pdf', 'docx', 'ts', 'tsx', 'js', 'py', 'png', 'jpg', 'jpeg', 'webp', 'gif'],
        },
        { name: 'All files', extensions: ['*'] },
      ],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled) return []

    if (result.filePaths.length > ATTACHMENT_LIMITS.files) throw new Error('Select up to 20 attachments at a time.')
    const attachments: Attachment[] = []
    for (const filePath of result.filePaths) {
      const ext = extname(filePath).toLowerCase()
      attachments.push(await attachmentDrafts.pick(filePath, MIME_BY_EXT[ext] || 'application/octet-stream'))
    }
    return attachments
  })

  handle('lumas:chooseWorkspace', async (): Promise<string | undefined> => {
    const win = getWindow()
    const options: Electron.OpenDialogOptions = {
      title: 'Choose project workspace folder',
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return undefined
    const selected = realpathSync.native(result.filePaths[0])
    if (!statSync(selected).isDirectory()) throw new Error('Choose a workspace directory.')
    db.rememberWorkspace(selected)
    return selected
  })

  handle('lumas:switchRecentWorkspace', (rawPath: unknown): AppSettings => {
    const selected = WorkspacePathSchema.parse(rawPath)
    if (!db.getSettings().recentWorkspaces?.includes(selected)) throw new Error('Choose this folder using the folder picker first.')
    if (!statSync(selected, { throwIfNoEntry: false })?.isDirectory()) throw new Error('This workspace folder is unavailable.')
    const resolved = realpathSync.native(selected)
    const isSameFolder = process.platform === 'win32' ? resolved.toLowerCase() === selected.toLowerCase() : resolved === selected
    if (!isSameFolder) throw new Error('This workspace folder has moved. Choose it again using the folder picker.')
    return db.rememberWorkspace(resolved)
  })

  handle('lumas:clearWorkspace', (): AppSettings => db.clearWorkspace())

  handle('lumas:getUsageStats', (rawRange: unknown) => {
    const range = z.enum(['rolling_24h', 'today', '7d', '30d', 'all']).optional().parse(rawRange) ?? 'rolling_24h'
    return db.getUsageStats(range)
  })

  handle('lumas:clearUsageStats', () => {
    db.clearUsageStats()
  })

  handle('lumas:getAboutDiagnostics', () =>
    db.getAboutDiagnostics({
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron || 'unknown',
      nodeVersion: process.versions.node || 'unknown',
      chromeVersion: process.versions.chrome || 'unknown',
      platform: process.platform,
      arch: process.arch,
      startedAt: PROCESS_STARTED_AT,
      dataDir: app.getPath('userData'),
    }),
  )

  handle('lumas:getAuditLog', () => db.listRecentAuditLogs())

  handle('lumas:saveSettings', (rawPatch: unknown): AppSettings => {
    const { workspacePath, recentWorkspaces, ...patch } = AppSettingsPatchSchema.parse(rawPatch)
    const current = db.getSettings()
    if ((workspacePath !== undefined && workspacePath !== current.workspacePath) ||
        (recentWorkspaces !== undefined && JSON.stringify(recentWorkspaces) !== JSON.stringify(current.recentWorkspaces))) {
      throw new Error('Use the folder picker or a recent workspace to change projects.')
    }
    if (patch.bridgeUrl) patch.bridgeUrl = validateBridgeUrl(patch.bridgeUrl)
    if (patch.defaultProviderId && !db.listProviders().some(item => item.enabled && item.id === patch.defaultProviderId)) {
      throw new Error('Choose an enabled provider as the default.')
    }
    if (patch.defaultProviderId === '') patch.defaultProviderId = undefined
    if (patch.defaultModelId === '') patch.defaultModelId = undefined
    const saved = db.saveSettings(patch)
    if (saved.theme !== current.theme) onThemeChanged?.(saved.theme)
    if ('mcpServers' in patch && mcpManager) {
      void mcpManager.ensureSynced(saved.mcpServers ?? [])
    }
    return saved
  })

  handle('lumas:installSkillFromUrl', async (rawUrl: unknown) => {
    const url = z.string().trim().min(1).max(2048).parse(rawUrl)
    const fetched = await fetchSkillAndMcpFromUrl(url)
    let result = upsertSkillInDb(db, fetched.skill)
    let mcpServer: McpServerConfig | undefined
    if (fetched.mcpServer) {
      const mcpSaved = upsertMcpServerInDb(db, fetched.mcpServer)
      mcpServer = mcpSaved.server
      result = { skill: result.skill, settings: mcpSaved.settings }
      if (mcpManager) {
        void mcpManager.ensureSynced(result.settings.mcpServers ?? [])
      }
    }
    emitChatEventToWindow(getWindow, { type: 'settings_updated', settings: result.settings })
    return { skill: result.skill, mcpServer, settings: result.settings }
  })

  handle('lumas:mcp:listStatus', async () => {
    const configs = db.getSettings().mcpServers ?? []
    if (!mcpManager) return []
    return mcpManager.ensureSynced(configs)
  })

  handle('lumas:mcp:refreshServer', async (rawId: unknown) => {
    const id = NonEmptyIdSchema.parse(rawId)
    const cfg = (db.getSettings().mcpServers ?? []).find(item => item.id === id)
    if (!cfg) throw new Error(`MCP server not found: ${id}`)
    if (!mcpManager) throw new Error('MCP manager unavailable')
    return mcpManager.refreshServer(cfg)
  })

  handle('lumas:mcp:testServer', async (rawConfig: unknown) => {
    const cfg = z.object({
      id: z.string().max(128).optional().default('test-mcp'),
      name: z.string().trim().min(1).max(80),
      transport: z.enum(['stdio', 'http']),
      auth: z.enum(['browser', 'bearer']).optional(),
      command: z.string().trim().max(512).optional(),
      args: z.array(z.string().max(1024)).max(64).optional(),
      env: z.record(z.string().max(256), z.string().max(4096)).optional(),
      cwd: z.string().trim().max(512).optional(),
      url: z.string().trim().max(1024).optional(),
      headers: z.record(z.string().max(256), z.string().max(4096)).optional(),
      enabled: z.boolean().optional().default(true),
    }).parse(rawConfig)
    if (!mcpManager) throw new Error('MCP manager unavailable')
    return mcpManager.testTransient(cfg)
  })

  handle('lumas:mcp:signIn', async (rawId: unknown) => {
    const id = NonEmptyIdSchema.parse(rawId)
    const cfg = db.getSettings().mcpServers?.find(item => item.id === id)
    if (!cfg || !mcpManager || cfg.auth !== 'browser' || cfg.transport !== 'http' || !cfg.enabled) {
      throw new Error('Save and enable this HTTP connection before signing in.')
    }
    return mcpManager.signIn(cfg)
  })

  handle('lumas:mcp:cancelSignIn', (rawId: unknown) => mcpManager?.cancelSignIn(NonEmptyIdSchema.parse(rawId)))

  handle('lumas:getInterruptedTask', (rawId: unknown) => {
    const conversationId = NonEmptyIdSchema.parse(rawId)
    return db.getInterruptedTask(conversationId)
  })

  handle('lumas:clearInterruptedTask', (rawId: unknown) => {
    const conversationId = NonEmptyIdSchema.parse(rawId)
    db.clearInterruptedTask(conversationId)
  })

  handle('lumas:getBridgeStatus', () => getBridgeStatus(db.getSettings().bridgeUrl))

  handle('lumas:getBridgeMessages', (rawAfter: unknown) => {
    const after = rawAfter === undefined ? undefined : NonEmptyIdSchema.parse(rawAfter)
    return getBridgeMessages(db.getSettings().bridgeUrl, after)
  })

  handle('lumas:sendBridgeMessage', (rawInput: unknown) => {
    const input = z.object({
      to: z.enum(['antigravity', 'codex']),
      type: z.enum(['message', 'task', 'result', 'status']),
      content: z.string().trim().min(1).max(50_000),
      conversationId: z.string().max(100).optional(),
    }).parse(rawInput)
    return sendBridgeMessage(input, db.getSettings().bridgeUrl)
  })

  handle('lumas:getUpdateState', () => {
    if (!updater) {
      return {
        repo: DEFAULT_UPDATE_REPO,
        currentVersion: app.getVersion(),
        status: 'idle' as const,
      }
    }
    return updater.getState()
  })

  handle('lumas:checkForUpdates', (rawManual: unknown) => {
    const manual = z.boolean().optional().parse(rawManual)
    if (!updater) throw new Error('App updater unavailable')
    return updater.checkForUpdates(manual ?? true)
  })

  handle('lumas:downloadUpdate', () => {
    if (!updater) throw new Error('App updater unavailable')
    return updater.downloadUpdate()
  })

  handle('lumas:installDownloadedUpdate', () => {
    if (!updater) throw new Error('App updater unavailable')
    updater.installDownloadedUpdate()
  })

  // ── Expert system ─────────────────────────────────────────────────────────
  handle('lumas:getExperts', () => db.getExperts())

  handle('lumas:saveExpert', (rawExpert: unknown) => {
    const expert = z.object({
      id: NonEmptyIdSchema,
      name: z.string().trim().min(1).max(80),
      description: z.string().max(400).optional(),
      systemPrompt: z.string().max(16000),
      category: z.string().max(60).optional(),
      icon: z.string().max(60).optional(),
      isBuiltin: z.boolean().optional(),
    }).strict().parse(rawExpert)
    db.saveExpert(expert as any)
  })

  handle('lumas:deleteExpert', (rawId: unknown) => {
    db.deleteExpert(NonEmptyIdSchema.parse(rawId))
  })

  // ── Agent Memory ──────────────────────────────────────────────────────────
  handle('lumas:getAgentMemories', (rawQuery?: unknown) => {
    const query = z.string().max(200).optional().parse(rawQuery)
    return db.listAgentMemories(query)
  })

  handle('lumas:saveAgentMemory', (rawItem: unknown) => {
    const item = z.object({
      id: z.string().optional(),
      key: z.string().trim().min(1).max(200),
      value: z.string().max(4000),
      category: z.enum(['preference', 'fact', 'project', 'workflow']).optional(),
      confidence: z.number().min(0).max(1).optional(),
      sourceConversationId: z.string().optional(),
    }).parse(rawItem)
    return db.saveAgentMemory(item as any)
  })

  handle('lumas:deleteAgentMemory', (rawId: unknown) => {
    db.deleteAgentMemory(NonEmptyIdSchema.parse(rawId))
  })

  handle('lumas:clearAgentMemories', () => {
    db.clearAgentMemories()
  })

  // ── Trajectory ────────────────────────────────────────────────────────────
  handle('lumas:getTrajectoryEvents', (rawConvId: unknown, rawMsgId?: unknown) => {
    const conversationId = NonEmptyIdSchema.parse(rawConvId)
    const messageId = NonEmptyIdSchema.optional().parse(rawMsgId)
    return db.listTrajectoryEvents(conversationId, messageId)
  })

  handle('lumas:clearTrajectory', (rawConvId: unknown) => {
    db.clearTrajectory(NonEmptyIdSchema.parse(rawConvId))
  })

  // ── Fork / Pin ────────────────────────────────────────────────────────────
  handle('lumas:forkConversation', async (rawId: unknown, rawFromMsgId?: unknown) => {
    const id = NonEmptyIdSchema.parse(rawId)
    const fromMessageId = NonEmptyIdSchema.optional().parse(rawFromMsgId)
    const forked = db.forkConversation(id, fromMessageId)
    const win = getWindow()
    if (win) {
      win.webContents.send('lumas:conversationCreated', forked)
    }
    return forked
  })

  handle('lumas:pinConversation', (rawId: unknown, rawPinned: unknown) => {
    const id = NonEmptyIdSchema.parse(rawId)
    const pinned = z.boolean().parse(rawPinned)
    db.pinConversation(id, pinned)
    const win = getWindow()
    if (win) {
      win.webContents.send('lumas:conversationPinned', { id, pinned })
    }
  })

  // ── Backup / Restore ──────────────────────────────────────────────────────
  handle('lumas:exportBackup', async () => {
    const data = db.exportBackup()
    const result = await dialog.showSaveDialog({
      title: 'Export Lumas Backup',
      defaultPath: `lumas-backup-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON Backup', extensions: ['json'] }],
    })
    if (result.canceled || !result.filePath) return { ok: false }
    const { writeFileSync } = await import('node:fs')
    writeFileSync(result.filePath, JSON.stringify(data, null, 2), 'utf-8')
    return { ok: true, path: result.filePath }
  })

  handle('lumas:restoreBackup', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Restore Lumas Backup',
      filters: [{ name: 'JSON Backup', extensions: ['json'] }],
      properties: ['openFile'],
    })
    if (result.canceled || !result.filePaths[0]) return { ok: false }
    const { readFileSync } = await import('node:fs')
    const raw = readFileSync(result.filePaths[0], 'utf-8')
    const data = JSON.parse(raw)
    db.restoreBackup(data)
    return { ok: true }
  })

  // ── Web Search ────────────────────────────────────────────────────────────
  handle('lumas:performWebSearch', async (rawQuery: unknown, rawProvider?: unknown) => {
    const query = z.string().trim().min(1).max(500).parse(rawQuery)
    const provider = z.string().optional().parse(rawProvider)
    const settings = db.getSettings()
    const webSearch = (settings as any).webSearch as { enabled: boolean; provider: string; apiKey: string } | undefined
    const chosenProvider = provider ?? webSearch?.provider ?? 'duckduckgo'
    const apiKey = webSearch?.apiKey ?? ''

    if (chosenProvider === 'tavily' && apiKey) {
      const res = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: apiKey, query, search_depth: 'basic', max_results: 5 }),
      })
      const json = await res.json() as { results?: Array<{ title: string; url: string; content: string }> }
      return (json.results ?? []).map(r => ({ title: r.title, url: r.url, snippet: r.content?.slice(0, 400) }))
    }

    if (chosenProvider === 'brave' && apiKey) {
      const res = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`, {
        headers: { 'Accept': 'application/json', 'X-Subscription-Token': apiKey },
      })
      const json = await res.json() as { web?: { results?: Array<{ title: string; url: string; description: string }> } }
      return (json.web?.results ?? []).map(r => ({ title: r.title, url: r.url, snippet: r.description?.slice(0, 400) }))
    }

    if (chosenProvider === 'serper' && apiKey) {
      const res = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-KEY': apiKey },
        body: JSON.stringify({ q: query, num: 5 }),
      })
      const json = await res.json() as { organic?: Array<{ title: string; link: string; snippet: string }> }
      return (json.organic ?? []).map(r => ({ title: r.title, url: r.link, snippet: r.snippet?.slice(0, 400) }))
    }

    // DuckDuckGo fallback (HTML scrape via instant answer API)
    try {
      const res = await fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`)
      const json = await res.json() as { RelatedTopics?: Array<{ Text?: string; FirstURL?: string }> }
      const results = (json.RelatedTopics ?? []).slice(0, 5).map(t => ({
        title: t.Text?.slice(0, 80) ?? '',
        url: t.FirstURL ?? '',
        snippet: t.Text?.slice(0, 400) ?? '',
      })).filter(r => r.url)
      return results
    } catch {
      return []
    }
  })

  // ── Context Window ────────────────────────────────────────────────────────
  handle('lumas:getContextWindowBreakdown', (rawConvId: unknown) => {
    return db.getContextWindowBreakdown(NonEmptyIdSchema.parse(rawConvId))
  })

  handle('lumas:voice:transcribe', (raw: unknown, lang: unknown) => {
    if (!(raw instanceof Uint8Array) || !raw.length || raw.length % 2 || raw.length > 16000 * 2 * 40) throw new Error('Invalid microphone audio.')
    return speechService.transcribe(raw, z.enum(['auto','en','hi','es','fr','de','pt','ar','ja','zh']).parse(lang))
  })
  handle('lumas:voice:audio', (text: unknown) => speechService.synthesize(z.string().min(1).max(2000).parse(text)))
  let voiceAgent: VoiceAgent | undefined
  function stopVoice() {
    speechService.stop()
    voiceAgent?.stop()
    voiceAgent = undefined
  }
  handle('lumas:voice:reply', (request: unknown) => {
    const input = z.object({ id: z.string().uuid(), providerId: NonEmptyIdSchema, modelId: NonEmptyIdSchema,
      mode: ChatModeSchema, intelligence: IntelligenceLevelSchema, conversationId: NonEmptyIdSchema.optional(),
      expertId: NonEmptyIdSchema.optional(), workspacePath: WorkspacePathSchema.optional(),
      lines: z.array(z.object({ role: z.enum(['user','assistant']), content: z.string().min(1).max(8000) })).min(1).max(64),
    }).parse(request)
    const source = input.conversationId ? db.getConversation(input.conversationId) : undefined
    if (input.conversationId && !source) throw new Error('The selected chat is unavailable.')
    const settings = db.getSettings()
    const workspace = source ? source.workspacePath : input.workspacePath
    if (!source && workspace && ![settings.workspacePath, ...(settings.recentWorkspaces ?? [])].includes(workspace)) {
      throw new Error('Choose a project folder via Open project first.')
    }
    function send(channel: string, ...payload: unknown[]) {
      const win = getWindow()
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, ...payload)
    }
    voiceAgent ??= new VoiceAgent(orchestrator,
      (id, text) => send('lumas:voice:delta', id, text),
      (id, action) => send('lumas:voice:action', id, action),
      event => send('lumas:voice:timeline', event))
    return voiceAgent.reply(input, workspace)
  })
  handle('lumas:voice:approve', (requestId: unknown, approved: unknown) => {
    voiceAgent?.approve(z.string().uuid().parse(requestId), z.boolean().parse(approved))
  })
  handle('lumas:voice:interrupt', () => {
    speechService.interrupt()
    voiceAgent?.interrupt()
  })
  handle('lumas:voice:stop', stopVoice)
  return stopVoice
}

export function emitChatEventToWindow(getWindow: () => BrowserWindow | null, event: ChatEvent): void {
  const win = getWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.send('lumas:chatEvent', event)
}
