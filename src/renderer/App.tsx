import * as React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import {
  Activity, ArrowLeft, ArrowRight, ArrowUp, Bell, Check, ChevronDown, ChevronRight,
  Clock3, Code2, Copy, Download, Eye, FileCode, FileDiff, FileEdit, FileMinus, FilePlus2, FileText, Folder, FolderPlus, Globe, LoaderCircle,
  Mic, MoreHorizontal, PanelLeft, PanelRightClose, PanelRightOpen, Pencil, Plus,
  Radio, Search, Send, Settings2, ShieldCheck, Square, Terminal, Trash2, X, Zap,
} from 'lucide-react'
import { VoiceMode } from './VoiceMode'
import {
  ATTACHMENT_LIMITS, modelAcceptsImages, PROVIDER_PRESETS,
  type AppSettings,
  type AppUpdateState,
  type Attachment,
  type BridgeMessage,
  type BridgeStatus,
  type ChatEvent,
  type ChatFileAction,
  type ChatMessage,
  type ChatMode,
  type ChatTimelineItem,
  type ChatToolStep,
  type ConversationSummary,
  type ExpertProfile,
  type InitialData,
  type IntelligenceLevel,
  type InterruptedTask,
  type ModelOption,
  type ProviderInput,
  type ProviderRecord,
  type WorkspaceFilePreview,
} from '@shared/contracts'

import { AccessPicker, ModelPicker, ProjectPicker } from './ComposerPickers'
import { ChatAttachments, importImageFiles, MarkdownImage } from './ChatAttachments'
import {
  buildSlashCatalog,
  extractSlashQuery,
  filterSlashCommands,
  resolveSlashCommandSubmission,
  SlashCommandMenu,
  type SlashCommandItem,
} from './SlashCommands'
import { SettingsDialog } from './SettingsDialog'
import { ProvidersPage } from './ProvidersPage'
import { folderName, LumasMark, WorkspaceRail, type Page } from './WorkspaceRail'
import { WorkspaceLibrary } from './WorkspaceLibrary'
import { SkillsPage } from './SkillsPage'
import { ExpertsPage } from './ExpertsPage'
import { ComputerControlOverlay } from './ComputerControlOverlay'
import { BrowserPanel } from './BrowserPanel'
import { NetworkInspector } from './NetworkInspector'
import { SessionHeading, SessionActions } from './SessionStart'
import { clearSessionDrafts, readDraft, saveDraft } from './session-drafts'

const emptySettings: AppSettings = {
  theme: 'dark',
  defaultIntelligence: 'medium',
  globalInstructions: '',
  bridgeUrl: 'http://127.0.0.1:11436',
}

const NAME_PROMPT_STORAGE_KEY = 'lumas.namePromptDismissed'

function isNamePromptDismissed(): boolean {
  try {
    return window.localStorage.getItem(NAME_PROMPT_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function markNamePromptDismissed(): void {
  try {
    window.localStorage.setItem(NAME_PROMPT_STORAGE_KEY, '1')
  } catch {
    // Ignore storage restrictions.
  }
}

function formatTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date)
}

function formatDuration(ms?: number) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)}s`
}

function formatWorkedDuration(ms?: number) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '<1s'
  const totalSec = Math.max(1, Math.round(ms / 1000))
  if (totalSec < 60) return `${totalSec}s`
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
}

function appendCappedOutput(existing: string | undefined, chunk: string, limit = 32_768): string {
  const next = (existing || '') + chunk
  return next.length <= limit ? next : `…\n${next.slice(next.length - limit)}`
}

function finishOpenThinkingItems(items: ChatTimelineItem[] | undefined): ChatTimelineItem[] | undefined {
  if (!items || !items.some(item => item.kind === 'thinking' && !item.done)) return items
  return items.map(item => (item.kind === 'thinking' && !item.done ? { ...item, done: true } : item))
}

function applyChatEventToMessages(current: ChatMessage[], event: ChatEvent): ChatMessage[] {
  if (event.type === 'message') {
    const idx = current.findIndex(item => item.id === event.message.id)
    if (idx >= 0) {
      return current.map((item, i) => (i === idx ? event.message : item))
    }
    return [...current, event.message]
  }

  if (event.type === 'thinking_delta') {
    const idx = current.findIndex(item => item.id === event.messageId)
    if (idx < 0) {
      return [
        ...current,
        {
          id: event.messageId,
          conversationId: event.conversationId,
          role: 'assistant',
          content: '',
          thinking: event.delta,
          steps: [],
          timeline: [{ id: event.blockId, kind: 'thinking', text: event.delta }],
          createdAt: new Date().toISOString(),
          status: 'streaming',
        },
      ]
    }
    return current.map((message, i) => {
      if (i !== idx) return message
      const timeline = [...(message.timeline || [])]
      const blockIndex = timeline.findIndex(item => item.kind === 'thinking' && item.id === event.blockId)
      if (blockIndex >= 0) {
        const existing = timeline[blockIndex] as Extract<ChatTimelineItem, { kind: 'thinking' }>
        timeline[blockIndex] = { ...existing, text: existing.text + event.delta, done: false }
      } else {
        timeline.push({ id: event.blockId, kind: 'thinking', text: event.delta })
      }
      return {
        ...message,
        thinking: (message.thinking || '') + event.delta,
        timeline,
        status: 'streaming',
      }
    })
  }

  if (event.type === 'delta') {
    const idx = current.findIndex(item => item.id === event.messageId)
    const blockId = event.blockId || 'text-default'
    if (idx < 0) {
      return [
        ...current,
        {
          id: event.messageId,
          conversationId: event.conversationId,
          role: 'assistant',
          content: event.delta,
          steps: [],
          timeline: [{ id: blockId, kind: 'text', text: event.delta }],
          createdAt: new Date().toISOString(),
          status: 'streaming',
        },
      ]
    }
    return current.map((message, i) => {
      if (i !== idx) return message
      const timeline = [...(finishOpenThinkingItems(message.timeline) || [])]
      const blockIndex = timeline.findIndex(item => item.kind === 'text' && item.id === blockId)
      if (blockIndex >= 0) {
        const existing = timeline[blockIndex] as Extract<ChatTimelineItem, { kind: 'text' }>
        timeline[blockIndex] = { ...existing, text: existing.text + event.delta }
      } else {
        timeline.push({ id: blockId, kind: 'text', text: event.delta })
      }
      return {
        ...message,
        content: message.content + event.delta,
        timeline,
        status: 'streaming',
      }
    })
  }

  if (event.type === 'tool_step') {
    const idx = current.findIndex(item => item.id === event.messageId)
    if (idx < 0) {
      return [
        ...current,
        {
          id: event.messageId,
          conversationId: event.conversationId,
          role: 'assistant',
          content: '',
          steps: [event.step],
          timeline: [{ id: `tl-${event.step.id}`, kind: 'tool', stepId: event.step.id }],
          createdAt: new Date().toISOString(),
          status: 'streaming',
        },
      ]
    }
    return current.map((message, i) => {
      if (i !== idx) return message
      const steps = [...(message.steps || [])]
      const stepIdx = steps.findIndex(item => item.id === event.step.id)
      if (stepIdx >= 0) steps[stepIdx] = event.step
      else steps.push(event.step)
      const timeline = [...(finishOpenThinkingItems(message.timeline) || [])]
      if (!timeline.some(item => item.kind === 'tool' && item.stepId === event.step.id)) {
        timeline.push({ id: `tl-${event.step.id}`, kind: 'tool', stepId: event.step.id })
      }
      return { ...message, steps, timeline, status: message.status === 'streaming' ? 'streaming' : message.status }
    })
  }

  if (event.type === 'terminal' && event.messageId && event.stepId) {
    return current.map(message => {
      if (message.id !== event.messageId) return message
      const steps = (message.steps || []).map(step =>
        step.id === event.stepId ? { ...step, output: appendCappedOutput(step.output, event.text) } : step,
      )
      return { ...message, steps }
    })
  }

  if (event.type === 'done') {
    return current.map(message =>
      message.conversationId === event.conversationId && message.status === 'streaming'
        ? { ...message, status: 'complete', timeline: finishOpenThinkingItems(message.timeline) }
        : message,
    )
  }

  return current
}

function mergeSavedMessages(saved: ChatMessage[], live: ChatMessage[] = []): ChatMessage[] {
  const liveById = new Map(live.map(item => [item.id, item]))
  const merged = saved.map(item => {
    const inMemory = liveById.get(item.id)
    if (inMemory?.status === 'complete' || inMemory?.status === 'error') return inMemory
    return item.status === 'streaming' && inMemory?.status === 'streaming' ? inMemory : item
  })
  const savedIds = new Set(saved.map(item => item.id))
  return [...merged, ...live.filter(item => !savedIds.has(item.id))]
}

function App() {
  const [data, setData] = useState<InitialData>({
    conversations: [], providers: [], models: [], settings: emptySettings,
  })
  const [messagesByConv, setMessagesByConv] = useState<Record<string, ChatMessage[]>>({})
  const [historyPage, setHistoryPage] = useState<{ id: string; older: ChatMessage[]; beforeId?: string }>()
  const [loadingOlder, setLoadingOlder] = useState(false)
  const olderRequest = useRef<object | undefined>(undefined)
  const chatScroll = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  const prependAnchor = useRef<{ element: Element; top: number } | undefined>(undefined)
  const [activeId, setActiveId] = useState<string>()
  const [page, setPage] = useState<Page>('chat')
  const [draft, setDraft] = useState('')
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [mode, setMode] = useState<ChatMode>('chat')
  const [intelligence, setIntelligence] = useState<IntelligenceLevel>('medium')
  const [providerId, setProviderId] = useState('')
  const [modelId, setModelId] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [activityByConv, setActivityByConv] = useState<Record<string, Extract<ChatEvent, { type: 'activity' }>[]>>({})
  const [terminalByConv, setTerminalByConv] = useState<Record<string, Extract<ChatEvent, { type: 'terminal' }>[]>>({})
  const [approvalsByConv, setApprovalsByConv] = useState<Record<string, Extract<ChatEvent, { type: 'approval' }>>>({})
  const [errorsByConv, setErrorsByConv] = useState<Record<string, string>>({})
  const [globalError, setGlobalError] = useState('')
  const [loading, setLoading] = useState(true)
  const [runs, setRuns] = useState<Record<string, { startedAt: number; stopping: boolean }>>({})
  const [backgroundTasks, setBackgroundTasks] = useState<Record<string, string>>({})
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [failedDraftsByConv, setFailedDraftsByConv] = useState<Record<string, { session: string; text: string; files: Attachment[] }>>({})
  const [interruptedTasksByConv, setInterruptedTasksByConv] = useState<Record<string, InterruptedTask>>({})
  /** Persisted background tasks killed on a previous app quit, keyed for resume/report. */
  const [backgroundTaskReports, setBackgroundTaskReports] = useState<Array<{
    pid: number
    conversationId: string
    messageId: string
    command: string
    shell: string | null
    cwd: string | null
    startedAt: string
    status: string
  }>>([])
  /** Octop-style expert library: built-in + custom experts that steer the agent's system prompt. */
  const [experts, setExperts] = useState<ExpertProfile[]>([])
  const [expertsLoading, setExpertsLoading] = useState(true)
  const [queuedByConv, setQueuedByConv] = useState<Record<string, Array<{
    id: string
    text: string
    content: string
    attachments: Attachment[]
    mode: ChatMode
    intelligence: IntelligenceLevel
    providerId: string
    modelId: string
  }>>>({})
  const [queueCollapsed, setQueueCollapsed] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelTab, setPanelTab] = useState<'activity' | 'review' | 'devtools'>('activity')
  const [autoSavePath, setAutoSavePath] = useState<string | undefined>()
  const [reviewMessageId, setReviewMessageId] = useState<string>()
  const [reviewSelectedFile, setReviewSelectedFile] = useState<string>()
  const [reviewFileMode, setReviewFileMode] = useState<'diff' | 'source'>('diff')
  const [reviewExpandedPaths, setReviewExpandedPaths] = useState<Record<string, boolean>>({})
  const [reviewSourceState, setReviewSourceState] = useState<{
    path: string
    loading: boolean
    preview?: WorkspaceFilePreview
    error?: string
  } | null>(null)
  const [railOpen, setRailOpen] = useState(true)
  const [settingsSection, setSettingsSection] = useState<string>()
  const [updateState, setUpdateState] = useState<AppUpdateState | null>(null)
  const [namePromptOpen, setNamePromptOpen] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [savingName, setSavingName] = useState(false)
  const [systemLight, setSystemLight] = useState(() => window.matchMedia('(prefers-color-scheme: light)').matches)
  const [providerDraft, setProviderDraft] = useState<ProviderInput | null>(null)
  const [providerOperation, setProviderOperation] = useState<'discover' | 'test' | 'save'>()
  const [draftModels, setDraftModels] = useState<ModelOption[]>([])
  const [draftHeaders, setDraftHeaders] = useState('')
  const [providerCheck, setProviderCheck] = useState<{ message: string; failed: boolean }>()
  const [providerNotice, setProviderNotice] = useState('')
  const [providerSearch, setProviderSearch] = useState('')
  const [modelSearch, setModelSearch] = useState('')
  const [modelMutationBusy, setModelMutationBusy] = useState(false)
  const [presetSearch, setPresetSearch] = useState('')
  const [scanningProviders, setScanningProviders] = useState(false)
  const [bridgeOnline, setBridgeOnline] = useState(false)
  const [bridgeThread, setBridgeThread] = useState<BridgeMessage[]>([])
  const [bridgeDraft, setBridgeDraft] = useState('')
  const [bridgeBusy, setBridgeBusy] = useState(false)
  const [voiceModeOpen, setVoiceModeOpen] = useState(false)
  const openVoiceMode = useCallback(() => setVoiceModeOpen(true), [])
  const endRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)

  const providers = data.providers
  const draftPreset = PROVIDER_PRESETS.find(preset => preset.kind === providerDraft?.kind)
  const matchingPresets = PROVIDER_PRESETS.filter(preset =>
    [preset.label, preset.category, preset.kind].join(' ').toLowerCase().includes(presetSearch.trim().toLowerCase()),
  )
  const selectedProvider = providers.find(provider => provider.id === providerId && provider.enabled)
  const selectedModel = modelId || selectedProvider?.modelId || ''
  const creatingConvRef = useRef(false)
  const newSessionWorkspaceRef = useRef<string | null>(data.settings.workspacePath ?? null)
  const providerDraftRef = useRef(providerDraft)
  providerDraftRef.current = providerDraft
  const runsRef = useRef(runs)
  runsRef.current = runs
  const submittedByConv = useRef<Record<string, { session: string; text: string; files: Attachment[] }>>({})
  const queuedByConvRef = useRef(queuedByConv)
  queuedByConvRef.current = queuedByConv
  const suppressAutoQueueRef = useRef(new Set<string>())
  const pendingInstantSendRef = useRef<Record<string, {
    id: string
    text: string
    content: string
    attachments: Attachment[]
    mode: ChatMode
    intelligence: IntelligenceLevel
    providerId: string
    modelId: string
  }>>({})
  const activeRef = useRef(activeId)
  activeRef.current = activeId
  const recentMessages = activeId ? messagesByConv[activeId] : undefined
  const messages = React.useMemo(() => {
    const recent = recentMessages || []
    if (!historyPage || historyPage.id !== activeId || !historyPage.older.length) return recent
    const recentById = new Map(recent.map(message => [message.id, message]))
    const older = historyPage.older.map(message => {
      const updated = recentById.get(message.id)
      recentById.delete(message.id)
      return updated || message
    })
    return [...older, ...recentById.values()]
  }, [activeId, historyPage, recentMessages])
  const activeRun = activeId ? runs[activeId] : undefined
  const sending = Boolean(activeRun) || (creatingConvRef.current && !activeId)
  const stopping = Boolean(activeRun?.stopping)
  const elapsed = activeRun ? Math.max(0, Math.floor((nowMs - activeRun.startedAt) / 1000)) : 0
  const activity = activeId ? (activityByConv[activeId] || []) : (activityByConv.__global__ || [])
  const terminal = activeId ? (terminalByConv[activeId] || []) : (terminalByConv.__global__ || [])
  const approval = activeId ? (approvalsByConv[activeId] ?? null) : null
  const respondFromMessage = React.useCallback((approved: boolean) => void approveCommand(approved, approval), [approval, activeId])
  const reviewFromMessage = React.useCallback(openReviewSidebar, [activeId])
  const pendingOtherApproval = Object.values(approvalsByConv).find(
    item => item.stepId && (page !== 'chat' || item.conversationId !== activeId),
  )
  const modalApproval = Object.values(approvalsByConv).find(item => !item.stepId) ?? null
  const activeControlStep = (messages || []).flatMap((m: ChatMessage) => m.steps || []).find((s: ChatToolStep) => s.status === 'running' && (s.name === 'computer_control' || (typeof s.label === 'string' && s.label.startsWith('PC '))))
  const isComputerControlling = Boolean(activeControlStep)
  const error = activeId ? (errorsByConv[activeId] ?? globalError) : globalError
  const failedDraft = activeId ? (failedDraftsByConv[activeId] ?? null) : null
  const interruptedTask = activeId ? (interruptedTasksByConv[activeId] ?? null) : null
  const activeQueue = activeId ? (queuedByConv[activeId] || []) : []
  const queueMode = data.settings.queueMode ?? 'after_completion'
  const setError = (value: string) => {
    const cid = activeRef.current
    if (!cid) {
      setGlobalError(value)
      return
    }
    setErrorsByConv(current => {
      if (!value) {
        if (!(cid in current)) return current
        const next = { ...current }
        delete next[cid]
        return next
      }
      return { ...current, [cid]: value }
    })
    if (!value) setGlobalError('')
  }
  const clearTerminal = () => {
    const key = activeRef.current || '__global__'
    setTerminalByConv(current => ({ ...current, [key]: [] }))
  }
  const profile = data.settings.profileName?.trim() || 'Local profile'
  const activeConversation = data.conversations.find(item => item.id === activeId)
  // A persisted conversation with a null workspace is intentionally project-free.
  // Use the global workspace only while the composer has not created a session yet.
  const workspacePath = activeConversation ? activeConversation.workspacePath : data.settings.workspacePath
  const slashCatalog = buildSlashCatalog(data.settings.customSkills, data.settings.workflows)
  const slashQuery = extractSlashQuery(draft)
  const slashMatches = !slashDismissed && slashQuery !== null ? filterSlashCommands(slashCatalog, slashQuery) : []
  const slashOpen = slashMatches.length > 0 && slashQuery !== null && !slashDismissed
  const clampedSlashIndex = slashMatches.length ? Math.min(slashIndex, slashMatches.length - 1) : 0
  const latestChangedMsg = [...messages].reverse().find(msg => {
    if (msg.role !== 'assistant' || !msg.steps?.length) return false
    const summary = summarizeFileChanges(msg.steps)
    return summary.files.length > 0 || summary.foldersCreated.length > 0
  })
  const activeReviewMsg = (reviewMessageId && messages.find(msg => msg.id === reviewMessageId)) || latestChangedMsg
  const reviewSummary = summarizeFileChanges(activeReviewMsg?.steps)
  const theme = data.settings.theme === 'system' ? (systemLight ? 'light' : 'dark') : data.settings.theme

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: light)')
    const refresh = () => setSystemLight(media.matches)
    media.addEventListener('change', refresh)
    return () => media.removeEventListener('change', refresh)
  }, [])
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])

  useEffect(() => {
    let mounted = true
    window.lumas.getInitialData().then(initial => {
      if (!mounted) return
      setData(initial)
      setBackgroundTasks(prev => ({
        ...Object.fromEntries((initial.activeBackgroundTasks || []).map(task => [task.stepId, task.conversationId])),
        ...prev,
      }))
      setActiveId(initial.activeConversationId || initial.conversations[0]?.id)
      setDraft(readDraft(initial.activeConversationId || initial.conversations[0]?.id))
      const activeConversation = initial.conversations.find(conversation => conversation.id === (initial.activeConversationId || initial.conversations[0]?.id))
      setIntelligence(activeConversation?.intelligence || initial.settings.defaultIntelligence)
      setMode(activeConversation?.mode || initial.settings.defaultMode || 'chat')
      selectConversationModel(activeConversation, initial)
      if (!initial.settings.profileName?.trim() && !isNamePromptDismissed()) {
        setNamePromptOpen(true)
        requestAnimationFrame(() => nameInputRef.current?.focus())
      }
      setLoading(false)
    }).catch(reason => {
      if (!mounted) return
      setLoading(false)
      setError(reason instanceof Error ? reason.message : 'Unable to load local app data')
    })
    return () => { mounted = false }
  }, [])

  useEffect(() => {
    olderRequest.current = undefined
    prependAnchor.current = undefined
    setLoadingOlder(false)
    setHistoryPage(undefined)
    followLatest.current = true
    if (!activeId) return
    let current = true
    const targetId = activeId
    const cachedBeforeRead = new Map((messagesByConv[targetId] || []).map(message => [message.id, message]))
    window.lumas.getMessagesPage(targetId).then(({ messages: saved, hasMore }) => {
      if (current) {
        setHistoryPage({ id: targetId, older: [], beforeId: hasMore ? saved[0]?.id : undefined })
        const pageIds = new Set(saved.map(message => message.id))
        setMessagesByConv(prev => ({
          ...prev,
          [targetId]: mergeSavedMessages(saved, prev[targetId]?.filter(msg =>
            pageIds.has(msg.id) || cachedBeforeRead.get(msg.id) !== msg)),
        }))
        setBackgroundTasks(prev => {
          const next = { ...prev }
          for (const msg of saved) {
            for (const step of msg.steps || []) {
              if (step.background && step.status === 'running') next[step.id] = targetId
              else delete next[step.id]
            }
          }
          return next
        })
      }
    }).catch(reason => {
      if (current) setError(reason instanceof Error ? reason.message : 'Unable to load conversation')
    })
    window.lumas.selectConversation(targetId).catch(() => undefined)
    // Also check for interrupted task on this conversation
    window.lumas.getInterruptedTask(targetId).then(task => {
      if (!current) return
      setInterruptedTasksByConv(prev => {
        if (task) return { ...prev, [targetId]: task }
        if (!(targetId in prev)) return prev
        const next = { ...prev }
        delete next[targetId]
        return next
      })
    }).catch(() => undefined)
    return () => { current = false }
  }, [activeId])

  // A conversation left open for hours should still have a bounded live tail.
  // Preserve loaded pages while the user is reading earlier messages.
  useEffect(() => {
    if (!activeId || historyPage?.id !== activeId || historyPage.older.length ||
        !followLatest.current || olderRequest.current || !recentMessages || recentMessages.length <= 80) return
    const keepFrom = recentMessages[recentMessages.length - 40].id
    setHistoryPage({ id: activeId, older: [], beforeId: keepFrom })
    setMessagesByConv(prev => {
      const list = prev[activeId]
      const start = list?.findIndex(message => message.id === keepFrom) ?? -1
      return start > 0 ? { ...prev, [activeId]: list.slice(start) } : prev
    })
  }, [activeId, historyPage, recentMessages])

  async function loadOlderMessages() {
    if (!historyPage?.beforeId || activeId !== historyPage.id || olderRequest.current) return
    const request = {}
    const { id, beforeId } = historyPage
    olderRequest.current = request
    setLoadingOlder(true)
    try {
      const result = await window.lumas.getMessagesPage(id, beforeId)
      if (olderRequest.current !== request || activeRef.current !== id) return
      const first = chatScroll.current?.querySelector('.message-row')
      if (first) prependAnchor.current = { element: first, top: first.getBoundingClientRect().top }
      followLatest.current = false
      setHistoryPage(prev => prev?.id === id ? {
        id, older: [...result.messages, ...prev.older], beforeId: result.hasMore ? result.messages[0]?.id : undefined,
      } : prev)
    } catch (reason) {
      if (olderRequest.current === request && activeRef.current === id) showFailure(reason, id)
    } finally {
      if (olderRequest.current === request) {
        olderRequest.current = undefined
        setLoadingOlder(false)
      }
    }
  }

  useEffect(() => {
    let active = true
    void window.lumas.getBackgroundTasks?.().then(tasks => {
      if (!active) return
      setBackgroundTaskReports(Array.isArray(tasks) ? tasks : [])
    }).catch(() => undefined)
    return () => { active = false }
  }, [])

  useEffect(() => window.lumas.onChatEvent(event => {
    if (event.type === 'message' || event.type === 'delta' || event.type === 'thinking_delta' || event.type === 'tool_step') {
      const cid = event.type === 'message' ? event.message.conversationId : event.conversationId
      setMessagesByConv(current => ({
        ...current,
        [cid]: applyChatEventToMessages(current[cid] || [], event),
      }))
      if (event.type === 'tool_step' && event.step.status !== 'awaiting_approval') {
        setApprovalsByConv(current => {
          if (current[cid]?.stepId !== event.step.id) return current
          const next = { ...current }
          delete next[cid]
          return next
        })
      }
      if (event.type === 'message' && event.message.role === 'assistant' && event.message.status === 'streaming' && cid) {
        setRuns(current => current[cid] ? current : { ...current, [cid]: { startedAt: Date.now(), stopping: false } })
      }
      if (event.type === 'message' && cid) {
        setBackgroundTasks(current => {
          const next = { ...current }
          for (const step of event.message.steps || []) {
            if (step.background && step.status === 'running') next[step.id] = cid
            else delete next[step.id]
          }
          return next
        })
      }
      if (event.type === 'tool_step' && cid) {
        setBackgroundTasks(current => {
          const next = { ...current }
          if (event.step.background && event.step.status === 'running') next[event.step.id] = cid
          else delete next[event.step.id]
          return next
        })
      }
    } else if (event.type === 'approval') {
      const cid = event.conversationId || '__global__'
      setApprovalsByConv(current => ({ ...current, [cid]: event }))
    } else if (event.type === 'activity') {
      const cid = event.conversationId || '__global__'
      setActivityByConv(current => {
        const list = current[cid] || []
        return { ...current, [cid]: [event, ...list.filter(item => item.id !== event.id)].slice(0, 40) }
      })
    } else if (event.type === 'terminal') {
      const cid = event.conversationId || '__global__'
      setTerminalByConv(current => ({
        ...current,
        [cid]: [...(current[cid] || []), event].slice(-200),
      }))
      if (event.conversationId && event.messageId && event.stepId) {
        const targetCid = event.conversationId
        setMessagesByConv(current => ({
          ...current,
          [targetCid]: applyChatEventToMessages(current[targetCid] || [], event),
        }))
      }
    } else if (event.type === 'settings_updated') {
      setData(current => ({ ...current, settings: event.settings }))
    } else if (event.type === 'providers_updated') {
      setData(current => ({ ...current, providers: event.providers, models: event.models }))
      const selection = currentSelection.current
      const activeProv = event.providers.find(item => item.enabled && item.id === selection.providerId)
      if (activeProv) {
        const available = event.models.filter(item => item.providerId === activeProv.id)
        if (selection.modelId && !available.some(item => item.id === selection.modelId)) {
          setModelId(activeProv.modelId || available[0]?.id || '')
        }
      }
      setDraftModels(current => {
        const activeDraft = providerDraftRef.current
        if (!activeDraft?.id) return current
        const nextModels = event.models.filter(item => item.providerId === activeDraft.id)
        const updatedProv = event.providers.find(item => item.id === activeDraft.id)
        if (updatedProv) {
          setProviderDraft(draft => (draft && draft.id === updatedProv.id ? { ...draft, modelId: updatedProv.modelId } : draft))
        }
        return nextModels
      })
    } else if (event.type === 'error') {
      const cid = event.conversationId
      const pendingDraft = submittedByConv.current[cid]
      if (pendingDraft) {
        setFailedDraftsByConv(current => ({ ...current, [cid]: pendingDraft }))
      }
      setErrorsByConv(current => ({ ...current, [cid]: event.message }))
    } else if (event.type === 'done') {
      const cid = event.conversationId
      setMessagesByConv(current => ({
        ...current,
        [cid]: applyChatEventToMessages(current[cid] || [], event),
      }))
      setApprovalsByConv(current => {
        if (!(cid in current)) return current
        const next = { ...current }
        delete next[cid]
        return next
      })
      setRuns(current => {
        if (!(cid in current)) return current
        const next = { ...current }
        delete next[cid]
        return next
      })
      // A backend-initiated background resume has no renderer-owned run loop
      // to drain this conversation's queue after completion.
      if (!runsRef.current[cid] && !suppressAutoQueueRef.current.has(cid)) {
        const queued = queuedByConvRef.current[cid] || []
        const [nextQueued, ...restQueue] = queued
        if (nextQueued) {
          setQueuedByConv(current => {
            if (!restQueue.length) {
              const next = { ...current }
              delete next[cid]
              return next
            }
            return { ...current, [cid]: restQueue }
          })
          void runConversationMessage(cid, nextQueued)
        }
      }
    }
  }), [])

  const hasRunningTurns = Object.keys(runs).length > 0
  useEffect(() => {
    if (!hasRunningTurns) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasRunningTurns, activeId])

  React.useLayoutEffect(() => {
    const viewport = chatScroll.current
    if (!viewport) return
    const anchor = prependAnchor.current
    if (anchor?.element.isConnected) {
      viewport.scrollTop += anchor.element.getBoundingClientRect().top - anchor.top
    } else if (followLatest.current) {
      viewport.scrollTop = viewport.scrollHeight
    }
    prependAnchor.current = undefined
  }, [messages, approval, activeId, page])

  useEffect(() => {
    const area = textareaRef.current
    if (!area) return
    area.style.height = 'auto'
    area.style.height = `${Math.min(area.scrollHeight, 208)}px`
  }, [draft, page])

  function startSession(preferences = data.settings, prompt = '', workspaceOverride?: string | null) {
    setVoiceModeOpen(false)
    newSessionWorkspaceRef.current = workspaceOverride !== undefined
      ? workspaceOverride
      : activeConversation
        ? activeConversation.workspacePath ?? null
        : preferences.workspacePath ?? null
    setActiveId(undefined)
    activeRef.current = undefined
    setReviewMessageId(undefined)
    setReviewSelectedFile(undefined)
    setReviewSourceState(null)
    setPage('chat')
    setMode(preferences.defaultMode || 'chat')
    setIntelligence(preferences.defaultIntelligence)
    selectConversationModel(undefined, { ...data, settings: preferences })
    setAttachments([])
    setDraft(prompt || readDraft())
    if (prompt) saveDraft(undefined, prompt)
    setGlobalError('')
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function showFailure(reason: unknown, conversationId?: string) {
    const msg = reason instanceof Error ? reason.message : String(reason)
    if (conversationId) {
      setErrorsByConv(current => ({ ...current, [conversationId]: msg }))
    } else {
      setError(msg)
    }
  }

  function report(action: Promise<unknown>) { void action.catch(reason => showFailure(reason)) }

  async function renameConversation(conversation: ConversationSummary, title: string) {
    await window.lumas.renameConversation(conversation.id, title)
    const updated = await window.lumas.getInitialData()
    setData(current => ({ ...current, conversations: updated.conversations }))
  }

  async function pinConversation(conversation: ConversationSummary) {
    await window.lumas.pinConversation(conversation.id, !conversation.pinned)
    const updated = await window.lumas.getInitialData()
    setData(current => ({ ...current, conversations: updated.conversations }))
  }

  async function archiveConversation(conversation: ConversationSummary, archived: boolean) {
    await window.lumas.archiveConversation(conversation.id, archived)
    const updated = await window.lumas.getInitialData()
    setData(current => ({ ...current, conversations: updated.conversations }))
    if (archived && activeId === conversation.id) {
      const next = updated.conversations.find(item => !item.archived)
      if (next) selectConversation(next)
      else startSession()
    }
  }

  async function branchConversation(conversation: ConversationSummary) {
    const branch = await window.lumas.forkConversation(conversation.id)
    const updated = await window.lumas.getInitialData()
    setData(current => ({ ...current, conversations: updated.conversations }))
    const createdBranch = updated.conversations.find(item => item.id === branch.id) ?? branch
    await window.lumas.selectConversation(createdBranch.id)
    activeRef.current = createdBranch.id
    selectConversation(createdBranch)
  }

  async function removeConversation(id: string) {
    if (data.settings.confirmDestructiveActions !== false && !window.confirm('Delete this session and its messages?')) return
    await window.lumas.deleteConversation(id)
    saveDraft(id, '')
    delete submittedByConv.current[id]
    setMessagesByConv(current => { const next = { ...current }; delete next[id]; return next })
    setActivityByConv(current => { const next = { ...current }; delete next[id]; return next })
    setTerminalByConv(current => { const next = { ...current }; delete next[id]; return next })
    setApprovalsByConv(current => { const next = { ...current }; delete next[id]; return next })
    setErrorsByConv(current => { const next = { ...current }; delete next[id]; return next })
    setFailedDraftsByConv(current => { const next = { ...current }; delete next[id]; return next })
    setRuns(current => { const next = { ...current }; delete next[id]; return next })
    setBackgroundTasks(current => Object.fromEntries(Object.entries(current).filter(([, conversationId]) => conversationId !== id)))
    setInterruptedTasksByConv(current => { const next = { ...current }; delete next[id]; return next })
    setQueuedByConv(current => { const next = { ...current }; delete next[id]; return next })
    delete pendingInstantSendRef.current[id]
    suppressAutoQueueRef.current.delete(id)
    setData(current => ({ ...current, conversations: current.conversations.filter(item => item.id !== id) }))
    if (id === activeId) startSession()
  }

  async function clearChats() {
    await window.lumas.clearConversations()
    clearSessionDrafts()
    submittedByConv.current = {}
    setMessagesByConv({})
    setFailedDraftsByConv({})
    setData(current => ({ ...current, conversations: [] }))
    setActivityByConv({})
    setTerminalByConv({})
    setApprovalsByConv({})
    setErrorsByConv({})
    setGlobalError('')
    setRuns({})
    setBackgroundTasks({})
    setInterruptedTasksByConv({})
    setQueuedByConv({})
    pendingInstantSendRef.current = {}
    suppressAutoQueueRef.current.clear()
    startSession()
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.repeat || settingsSection || providerDraft || namePromptOpen || modalApproval) return
      if (event.key === 'Escape' && activeRun && !activeRun.stopping) {
        event.preventDefault()
        stopTurn()
        return
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (event.shiftKey) {
        if (key === 't') {
          event.preventDefault()
          const isDark = data.settings.theme === 'dark' || (data.settings.theme === 'system' && !systemLight)
          void savePreferences({ theme: isDark ? 'light' : 'dark' })
        } else if (key === 'v') {
          event.preventDefault()
          setVoiceModeOpen(v => !v)
        }
        return
      }
      switch (key) {
        case ',': event.preventDefault(); setSettingsSection('general'); break
        case 'k': event.preventDefault(); setPage('search'); break
        case 'n': event.preventDefault(); startSession(); break
        case 'b': event.preventDefault(); setRailOpen(value => !value); break
        case 'j': event.preventDefault(); setPage('chat'); setPanelOpen(value => page !== 'chat' || !value); break
        case 'm': event.preventDefault(); document.querySelector<HTMLButtonElement>('.cp-model-trigger')?.click(); break
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })

  useEffect(() => {
    let active = true
    window.lumas.getUpdateState?.().then((state) => {
      if (active) setUpdateState(state)
    }).catch(() => undefined)
    const unsubscribe = window.lumas.onUpdateState?.((state) => {
      if (active) setUpdateState(state)
    })
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [])

  const devtoolsAutoOpenedRef = useRef(false)

  useEffect(() => {
    if (!data.settings.browserNetworkTools) {
      devtoolsAutoOpenedRef.current = false
    }
  }, [data.settings.browserNetworkTools])

  useEffect(() => {
    let active = true
    void window.lumas.browserNetGetAutoSavePath?.().then((path) => {
      if (active && path) setAutoSavePath(path)
    }).catch(() => undefined)
    const unsubSave = window.lumas.onBrowserNetAutoSaved?.((dataSave) => {
      if (active && dataSave.path) {
        setAutoSavePath(dataSave.path)
        if (data.settings.browserNetworkTools && !devtoolsAutoOpenedRef.current) {
          devtoolsAutoOpenedRef.current = true
          setPanelOpen(true)
          setPanelTab('devtools')
        }
      }
    })
    const unsubReq = window.lumas.onBrowserNetRequest?.((req) => {
      if (!active || req.id === '__clear__') return
      if (data.settings.browserNetworkTools && !devtoolsAutoOpenedRef.current) {
        devtoolsAutoOpenedRef.current = true
        setPanelOpen(true)
        setPanelTab('devtools')
      }
    })
    return () => {
      active = false
      unsubSave?.()
      unsubReq?.()
    }
  }, [data.settings.browserNetworkTools])

  function selectConversationModel(conversation: ConversationSummary | undefined, source: InitialData) {
    const enabled = source.providers.filter(provider => provider.enabled)
    const saved = enabled.find(provider => provider.id === conversation?.providerId)
    const preferred = enabled.find(provider => provider.id === source.settings.defaultProviderId)
    const fallback = enabled.find(provider => provider.modelId || source.models.some(model => model.providerId === provider.id))
    const provider = saved || preferred || fallback
    const remembered = saved ? conversation?.modelId : preferred ? source.settings.defaultModelId : undefined
    setProviderId(provider?.id || '')
    setModelId(remembered || provider?.modelId || source.models.find(model => model.providerId === provider?.id)?.id || '')
  }

  function selectConversation(conversation: ConversationSummary) {
    if (activeId !== conversation.id) {
      setVoiceModeOpen(false)
      setDraft(readDraft(conversation.id))
      setAttachments([])
      setReviewMessageId(undefined)
      setReviewSelectedFile(undefined)
      setReviewSourceState(null)
    }
    activeRef.current = conversation.id
    setActiveId(conversation.id)
    setMode(conversation.mode)
    setIntelligence(conversation.intelligence)
    selectConversationModel(conversation, data)
    setGlobalError('')
    setPage('chat')
  }

  function loadSourceIntoReview(filePath: string) {
    setReviewSourceState({ path: filePath, loading: true })
    void window.lumas.readWorkspaceFile(filePath, activeId).then(preview => {
      setReviewSourceState(current => (current?.path === filePath ? { path: filePath, loading: false, preview } : current))
    }).catch(reason => {
      const errorMsg = reason instanceof Error ? reason.message : 'Unable to read workspace file.'
      setReviewSourceState(current => (current?.path === filePath ? { path: filePath, loading: false, error: errorMsg } : current))
    })
  }

  function openReviewSidebar(messageId?: string, filePath?: string, preferredMode: 'diff' | 'source' = 'diff') {
    setPage('chat')
    setPanelOpen(true)
    setPanelTab('review')
    if (messageId) setReviewMessageId(messageId)
    setReviewSelectedFile(filePath)
    setReviewFileMode(preferredMode)
    if (filePath && preferredMode === 'source') {
      loadSourceIntoReview(filePath)
    } else if (filePath) {
      setReviewExpandedPaths(current => ({ ...current, [filePath]: true }))
    }
  }

  function changeSession(patch: Partial<{ providerId: string; modelId: string; mode: ChatMode; intelligence: IntelligenceLevel; expertId?: string }>) {
    const next = { providerId, modelId: selectedModel, mode, intelligence, ...patch }
    setProviderId(next.providerId)
    setModelId(next.modelId)
    setMode(next.mode)
    setIntelligence(next.intelligence)
    if (activeId && next.providerId && next.modelId) {
      const id = activeId
      report(window.lumas.saveConversationSettings(id, next).then(() => {
        setData(current => ({ ...current, conversations: current.conversations.map(item => item.id === id ? { ...item, ...next } : item) }))
      }))
    }
  }

  /** Activate an expert as the default for new conversations (Octop expert steering). */
  function setActiveExpert(expertId: string) {
    void savePreferences({ activeExpertId: expertId })
    if (activeId) {
      void window.lumas.saveConversationSettings(activeId, {
        providerId, modelId: selectedModel, mode, intelligence, expertId,
      }).then(() => {
        setData(current => ({ ...current, conversations: current.conversations.map(item => item.id === activeId ? { ...item, expertId } : item) }))
      })
    }
  }

  async function onSelectExpert(expertId: string) {
    await setActiveExpert(expertId)
  }

  function applySlashSelection(item: SlashCommandItem) {
    setSlashDismissed(true)
    if (item.modeOverride) changeSession({ mode: item.modeOverride })
    if (item.intelligenceOverride) changeSession({ intelligence: item.intelligenceOverride })
    if (item.instant === 'new') {
      saveDraft(activeId, '')
      startSession()
      return
    }
    if (item.instant === 'skills') {
      saveDraft(activeId, '')
      setDraft('')
      setPage('skills')
      return
    }
    if (item.instant === 'voice') {
      saveDraft(activeId, '')
      setDraft('')
      openVoiceMode()
      return
    }
    if (item.id === 'compact' || item.id === 'review') {
      const nextText = `/${item.command} `
      setDraft(nextText)
      saveDraft(activeId, nextText)
      requestAnimationFrame(() => textareaRef.current?.focus())
      return
    }
    const nextText = `/${item.command} `
    setDraft(nextText)
    saveDraft(activeId, nextText)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  async function sendCurrentMessage() {
    const rawContent = draft.trim()
    const activeText = draft
    if (!rawContent && attachments.length === 0) return
    const resolvedSlash = resolveSlashCommandSubmission(rawContent, slashCatalog)
    if (resolvedSlash.instant === 'new') {
      setDraft('')
      saveDraft(activeId, '')
      startSession()
      return
    }
    if (resolvedSlash.instant === 'skills') {
      setDraft('')
      saveDraft(activeId, '')
      setPage('skills')
      return
    }
    if (resolvedSlash.instant === 'voice') {
      setDraft('')
      saveDraft(activeId, '')
      openVoiceMode()
      return
    }
    const effectiveMode = resolvedSlash.modeOverride ?? mode
    const effectiveIntelligence = resolvedSlash.intelligenceOverride ?? intelligence
    if (resolvedSlash.modeOverride || resolvedSlash.intelligenceOverride) {
      changeSession({ mode: effectiveMode, intelligence: effectiveIntelligence })
    }
    const content = resolvedSlash.content
    if (!content && attachments.length === 0) return
    const selectedCatalogModel = data.models.find(item => item.providerId === providerId && item.id === selectedModel)
    if (attachments.some(file => file.mimeType.startsWith('image/')) && modelAcceptsImages(selectedCatalogModel) === false) {
      setError(`${selectedModel} does not accept images. Choose a vision model or remove the image.`)
      return
    }
    if (!selectedProvider || !selectedModel) {
      setPage('providers')
      setProviderNotice('Add a provider and select a model to start chatting.')
      return
    }
    if (activeId && Boolean(runsRef.current[activeId])) {
      const targetId = activeId
      const queuedItem = {
        id: crypto.randomUUID(),
        text: activeText,
        content,
        attachments: [...attachments],
        mode: effectiveMode,
        intelligence: effectiveIntelligence,
        providerId,
        modelId: selectedModel,
      }
      saveDraft(targetId, '')
      setDraft('')
      setAttachments([])
      suppressAutoQueueRef.current.delete(targetId)
      if ((data.settings.queueMode ?? 'after_completion') === 'instantly') {
        pendingInstantSendRef.current[targetId] = queuedItem
        setRuns(current => current[targetId] ? { ...current, [targetId]: { ...current[targetId], stopping: true } } : current)
        void window.lumas.cancelGeneration(targetId).catch(reason => showFailure(reason, targetId))
      } else {
        setQueuedByConv(current => ({
          ...current,
          [targetId]: [...(current[targetId] || []), queuedItem],
        }))
        setQueueCollapsed(false)
      }
      return
    }
    if (creatingConvRef.current) return
    const previousDraftKey = activeId
    let conversationId = activeId
    setGlobalError('')
    if (conversationId) {
      suppressAutoQueueRef.current.delete(conversationId)
      setErrorsByConv(current => {
        if (!(conversationId! in current)) return current
        const next = { ...current }
        delete next[conversationId!]
        return next
      })
      setFailedDraftsByConv(current => {
        if (!(conversationId! in current)) return current
        const next = { ...current }
        delete next[conversationId!]
        return next
      })
    } else {
      creatingConvRef.current = true
    }
    try {
      if (!conversationId) {
        const conversation = await window.lumas.createConversation({ workspacePath: newSessionWorkspaceRef.current })
        conversationId = conversation.id
        creatingConvRef.current = false
        setData(current => ({ ...current, conversations: [conversation, ...current.conversations] }))
        if (activeRef.current === undefined) {
          activeRef.current = conversationId
          setActiveId(conversationId)
        }
      }
      const targetId = conversationId
      saveDraft(previousDraftKey, '')
      saveDraft(targetId, '')
      setDraft('')
      setAttachments([])
      setInterruptedTasksByConv(current => {
        if (!(targetId in current)) return current
        const next = { ...current }
        delete next[targetId]
        return next
      })
      void window.lumas.clearInterruptedTask(targetId).catch(() => undefined)
      await runConversationMessage(targetId, {
        id: crypto.randomUUID(),
        text: activeText,
        content,
        attachments: attachments,
        mode: effectiveMode,
        intelligence: effectiveIntelligence,
        providerId,
        modelId: selectedModel,
      })
    } catch (reason) {
      creatingConvRef.current = false
      showFailure(reason, conversationId)
    }
  }

  async function runConversationMessage(
    targetId: string,
    payload: {
      id: string
      text: string
      content: string
      attachments: Attachment[]
      mode: ChatMode
      intelligence: IntelligenceLevel
      providerId: string
      modelId: string
    },
    onSuccess?: () => void | Promise<void>,
  ) {
    let keepRunning = true
    let activePayload = payload
    while (keepRunning) {
      keepRunning = false
      setRuns(current => ({ ...current, [targetId]: { startedAt: Date.now(), stopping: false } }))
      setNowMs(Date.now())
      submittedByConv.current[targetId] = { session: targetId, text: activePayload.text, files: activePayload.attachments }
      try {
        await window.lumas.sendMessage({
          conversationId: targetId,
          content: activePayload.content,
          providerId: activePayload.providerId,
          modelId: activePayload.modelId,
          mode: activePayload.mode,
          intelligence: activePayload.intelligence,
          attachments: activePayload.attachments,
        })
        if (activePayload === payload && onSuccess) await onSuccess()
      } catch (reason) {
        showFailure(reason, targetId)
        const failed = submittedByConv.current[targetId]
        if (failed) {
          setFailedDraftsByConv(current => ({ ...current, [failed.session]: failed }))
          if (!readDraft(failed.session)) saveDraft(failed.session, failed.text)
          if (activeRef.current === failed.session) {
            setDraft(current => current || failed.text)
            setAttachments(current => current.length ? current : failed.files)
          }
        }
      } finally {
        delete submittedByConv.current[targetId]
        const instantNext = pendingInstantSendRef.current[targetId]
        if (instantNext) {
          delete pendingInstantSendRef.current[targetId]
          activePayload = instantNext
          keepRunning = true
        } else if (!suppressAutoQueueRef.current.has(targetId) && (queuedByConvRef.current[targetId]?.length ?? 0) > 0) {
          const [nextQueued, ...restQueue] = queuedByConvRef.current[targetId]
          setQueuedByConv(current => {
            if (!restQueue.length) {
              const next = { ...current }
              delete next[targetId]
              return next
            }
            return { ...current, [targetId]: restQueue }
          })
          activePayload = nextQueued
          keepRunning = true
        } else {
          suppressAutoQueueRef.current.delete(targetId)
          setRuns(current => {
            if (!(targetId in current)) return current
            const next = { ...current }
            delete next[targetId]
            return next
          })
          report(window.lumas.getInitialData().then(updated => setData(current => ({ ...current, conversations: updated.conversations }))))
        }
      }
    }
  }

  function sendQueuedItemNow(targetId: string, itemId: string) {
    const queue = queuedByConvRef.current[targetId] || []
    const item = queue.find(entry => entry.id === itemId)
    if (!item) return
    const rest = queue.filter(entry => entry.id !== itemId)
    setQueuedByConv(current => {
      if (!rest.length) {
        const next = { ...current }
        delete next[targetId]
        return next
      }
      return { ...current, [targetId]: rest }
    })
    suppressAutoQueueRef.current.delete(targetId)
    if (runsRef.current[targetId]) {
      pendingInstantSendRef.current[targetId] = item
      setRuns(current => current[targetId] ? { ...current, [targetId]: { ...current[targetId], stopping: true } } : current)
      void window.lumas.cancelGeneration(targetId).catch(reason => showFailure(reason, targetId))
    } else {
      void runConversationMessage(targetId, item)
    }
  }

  function editQueuedItem(targetId: string, itemId: string) {
    const queue = queuedByConvRef.current[targetId] || []
    const item = queue.find(entry => entry.id === itemId)
    if (!item) return
    const rest = queue.filter(entry => entry.id !== itemId)
    setQueuedByConv(current => {
      if (!rest.length) {
        const next = { ...current }
        delete next[targetId]
        return next
      }
      return { ...current, [targetId]: rest }
    })
    setDraft(item.text)
    saveDraft(targetId, item.text)
    setAttachments(item.attachments)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function removeQueuedItem(targetId: string, itemId: string) {
    setQueuedByConv(current => {
      const rest = (current[targetId] || []).filter(entry => entry.id !== itemId)
      if (!rest.length) {
        const next = { ...current }
        delete next[targetId]
        return next
      }
      return { ...current, [targetId]: rest }
    })
  }

  function stopTurn() {
    const id = activeId
    if (!id || !runsRef.current[id]) return
    suppressAutoQueueRef.current.add(id)
    delete pendingInstantSendRef.current[id]
    setRuns(current => current[id] ? { ...current, [id]: { ...current[id], stopping: true } } : current)
    setApprovalsByConv(current => {
      if (!(id in current)) return current
      const next = { ...current }
      delete next[id]
      return next
    })
    void window.lumas.cancelGeneration(id).catch(reason => {
      setRuns(current => current[id] ? { ...current, [id]: { ...current[id], stopping: false } } : current)
      showFailure(reason, id)
    })
  }

  function editFailedRequest() {
    if (!failedDraft || activeId !== failedDraft.session || (draft && draft !== failedDraft.text)) return
    setDraft(failedDraft.text)
    saveDraft(activeId, failedDraft.text)
    setAttachments(failedDraft.files)
    setFailedDraftsByConv(current => {
      const next = { ...current }
      delete next[failedDraft.session]
      return next
    })
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function dismissInterruptedTask() {
    if (!activeId || !interruptedTask) return
    const cid = activeId
    window.lumas.clearInterruptedTask(cid).catch(() => undefined)
    setInterruptedTasksByConv(current => { const next = { ...current }; delete next[cid]; return next })
  }

  function continueInterruptedTask() {
    if (!activeId || !interruptedTask || sending) return
    const cid = activeId
    if (!selectedProvider || !selectedModel) {
      setPage('providers')
      setProviderNotice('Add a provider and select a model to continue.')
      return
    }
    let savedAttachments: Attachment[] = []
    try {
      const parsed: unknown = JSON.parse(interruptedTask.attachmentsJson || '[]')
      if (Array.isArray(parsed)) {
        savedAttachments = parsed.filter((item): item is Attachment =>
          Boolean(item && typeof item === 'object' &&
            typeof (item as Attachment).name === 'string' &&
            typeof (item as Attachment).mimeType === 'string' &&
            typeof (item as Attachment).size === 'number' &&
            ((item as Attachment).path === undefined || typeof (item as Attachment).path === 'string')),
        )
      }
    } catch {
      showFailure(new Error('The saved task attachments could not be read. The interrupted task is still preserved.'), cid)
      return
    }
    const originalTask = interruptedTask.userContent.trim()
    const prompt = originalTask
      ? `Continue the interrupted task from the conversation history. Resume from the last completed step and continue this original request:\n\n${originalTask}`
      : 'Continue the interrupted task from the conversation history, resuming from the last completed step.'
    void runConversationMessage(cid, {
      id: crypto.randomUUID(),
      text: prompt,
      content: prompt,
      attachments: savedAttachments,
      mode,
      intelligence,
      providerId,
      modelId: selectedModel,
    }, async () => {
      try {
        await window.lumas.clearInterruptedTask(cid)
        setInterruptedTasksByConv(current => { const next = { ...current }; delete next[cid]; return next })
      } catch (reason) {
        showFailure(reason, cid)
      }
    })
  }

  function continueBackgroundTask(task: (typeof backgroundTaskReports)[number]) {
    if (!selectedProvider || !selectedModel || sending) return
    const cid = task.conversationId
    const prompt = `Continue the background task from a previous session. The command below was interrupted when Lumas last quit. Re-running it now:\\n\\n${task.command}`
    void runConversationMessage(cid, {
      id: crypto.randomUUID(),
      text: prompt,
      content: prompt,
      attachments: [],
      mode,
      intelligence,
      providerId,
      modelId: selectedModel,
    }, async () => {
      try {
        setBackgroundTaskReports(prev => prev.filter(t => t.pid !== task.pid))
      } catch (reason) {
        showFailure(reason, cid)
      }
    })
  }

  function dismissBackgroundTask(task: (typeof backgroundTaskReports)[number]) {
    void window.lumas.clearBackgroundTask(task.pid).catch(() => undefined)
    setBackgroundTaskReports(prev => prev.filter(t => t.pid !== task.pid))
  }

  async function attachFiles(imagesOnly = false) {
    try {
      const files = await window.lumas.pickAttachments(imagesOnly)
      if (files.length + attachments.length > ATTACHMENT_LIMITS.files) throw new Error('A message can contain up to 20 files.')
      const imageSize = [...attachments, ...files].reduce((sum, file) => sum + (file.mimeType.startsWith('image/') ? file.size : 0), 0)
      if (imageSize > ATTACHMENT_LIMITS.imageBytes) throw new Error('Attach up to 12 MiB of images per message.')
      setAttachments(current => [...current, ...files])
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not attach those files')
    }
  }

  const currentSelection = useRef({ providerId, modelId: selectedModel })
  currentSelection.current = { providerId, modelId: selectedModel }

  async function refreshProviders(changedProviderId?: string) {
    const updated = await window.lumas.getInitialData()
    setData(current => ({ ...current, providers: updated.providers, models: updated.models, settings: updated.settings }))
    const selection = currentSelection.current
    const selected = updated.providers.find(item => item.enabled && item.id === selection.providerId)
    if (!selected) {
      selectConversationModel(undefined, updated)
    } else if (changedProviderId === selected.id) {
      const available = updated.models.filter(item => item.providerId === selected.id)
      if (selection.modelId !== selected.modelId && !available.some(item => item.id === selection.modelId)) {
        setModelId(selected.modelId || available[0]?.id || '')
      }
    }
    return updated
  }

  async function detectLocalProviders() {
    if (scanningProviders || !window.lumas.detectLocalProviders) return
    setScanningProviders(true)
    setProviderNotice('')
    try {
      await window.lumas.detectLocalProviders()
      const updated = await refreshProviders()
      const count = updated.providers.filter(provider => provider.enabled && PROVIDER_PRESETS.some(preset => preset.kind === provider.kind && preset.localProbePath)).length
      setProviderNotice(`Scan complete. ${count} local ${count === 1 ? 'provider is' : 'providers are'} enabled.`)
    } catch (reason) {
      setProviderNotice(reason instanceof Error ? reason.message : 'Local provider scan failed.')
    } finally {
      setScanningProviders(false)
    }
  }

  async function saveProvider() {
    if (!providerDraft || providerOperation) return
    setProviderOperation('save')
    setProviderCheck(undefined)
    try {
      const payload: ProviderInput = !providerDraft.id && draftModels.length > 0
        ? { ...providerDraft, keepModelIds: draftModels.map(model => model.id) }
        : providerDraft
      const result = await window.lumas.saveProvider(payload)
      setProviderDraft(null)
      try {
        await refreshProviders(result.provider.id)
      } catch (reason) {
        setProviderNotice(`Provider saved. Could not refresh the list. ${reason instanceof Error ? reason.message : ''}`)
        return
      }
      setProviderNotice(
        result.catalogError
          ? `Provider saved. Model catalog unavailable. ${result.catalogError}`
          : result.warning
            ? `Provider saved with ${result.models.length} ${result.models.length === 1 ? 'model' : 'models'}. ${result.warning}`
            : `Provider saved with ${result.models.length} ${result.models.length === 1 ? 'model' : 'models'}.`,
      )
    } catch (reason) {
      setProviderCheck({ message: reason instanceof Error ? reason.message : 'Provider could not be saved', failed: true })
    } finally {
      setProviderOperation(undefined)
    }
  }

  async function inspectProvider(testChat: boolean) {
    if (!providerDraft || providerOperation) return
    setProviderOperation(testChat ? 'test' : 'discover')
    setProviderCheck(undefined)
    try {
      const inspection = await window.lumas.inspectProvider(providerDraft, testChat)
      if (!inspection.catalogError) setDraftModels(inspection.models)
      const count = inspection.models.length
      const catalogStatus = inspection.catalogError
        ? `Model catalog unavailable. ${inspection.catalogError}`
        : `${count} ${count === 1 ? 'model' : 'models'} found.`
      const partialNote = !inspection.catalogError && count > 0 && inspection.chat?.ok === false
        ? 'You can click Verify & add to save all discovered models and pick any free or funded model.'
        : undefined
      setProviderCheck({
        message: [catalogStatus, inspection.chat?.message, partialNote].filter(Boolean).join(' '),
        failed: Boolean(inspection.catalogError || inspection.chat?.ok === false),
      })
    } catch (reason) {
      setProviderCheck({ message: reason instanceof Error ? reason.message : 'Provider check failed', failed: true })
    } finally {
      setProviderOperation(undefined)
    }
  }

  function updateProviderDraft(patch: Partial<ProviderInput>) {
    setProviderDraft(current => current ? { ...current, ...patch } : current)
    setProviderCheck(undefined)
    if ('kind' in patch || 'baseUrl' in patch || 'apiKey' in patch || 'customHeaders' in patch || 'region' in patch || 'accountId' in patch) {
      setDraftModels([])
      setModelSearch('')
    }
  }

  function applyUpdatedProviderModels(result: { provider: ProviderRecord; models: ModelOption[] }, notice: string) {
    setData(current => ({
      ...current,
      providers: current.providers.map(item => (item.id === result.provider.id ? result.provider : item)),
      models: [
        ...current.models.filter(model => model.providerId !== result.provider.id),
        ...result.models,
      ],
    }))
    setDraftModels(result.models)
    setProviderDraft(current => (current && current.id === result.provider.id
      ? { ...current, modelId: result.provider.modelId }
      : current))
    if (
      currentSelection.current.providerId === result.provider.id &&
      !result.models.some(model => model.id === currentSelection.current.modelId)
    ) {
      setModelId(result.provider.modelId || result.models[0]?.id || '')
    }
    setProviderCheck({ message: notice, failed: false })
  }

  async function removeDraftModel(targetModelId: string) {
    if (!providerDraft || providerOperation || modelMutationBusy) return
    if (!providerDraft.id) {
      const next = draftModels.filter(model => model.id !== targetModelId)
      setDraftModels(next)
      if (providerDraft.modelId === targetModelId) {
        updateProviderDraft({ modelId: next[0]?.id || '' })
      }
      setProviderCheck({
        message: `Removed ${targetModelId} from draft list. ${next.length} ${next.length === 1 ? 'model' : 'models'} remaining.`,
        failed: false,
      })
      return
    }
    setModelMutationBusy(true)
    setProviderCheck(undefined)
    try {
      const res = await window.lumas.deleteProviderModel(providerDraft.id, targetModelId)
      applyUpdatedProviderModels(
        res,
        `Removed ${targetModelId}. ${res.models.length} ${res.models.length === 1 ? 'model' : 'models'} remaining.`,
      )
    } catch (reason) {
      setProviderCheck({
        message: reason instanceof Error ? reason.message : 'Could not remove model.',
        failed: true,
      })
    } finally {
      setModelMutationBusy(false)
    }
  }

  async function keepOnlyFreeDraftModels() {
    if (!providerDraft || providerOperation || modelMutationBusy) return
    const freeIds = draftModels
      .filter(model => /:free\b|\(free\)/i.test(model.id) || /\(free\)\s*$/i.test(model.name))
      .map(model => model.id)
    if (freeIds.length === 0) return
    if (!providerDraft.id) {
      const freeSet = new Set(freeIds)
      const next = draftModels.filter(model => freeSet.has(model.id))
      setDraftModels(next)
      if (!freeSet.has(providerDraft.modelId)) {
        updateProviderDraft({ modelId: next[0]?.id || '' })
      }
      setProviderCheck({
        message: `Kept ${next.length} free ${next.length === 1 ? 'model' : 'models'}. Click Verify & add to save.`,
        failed: false,
      })
      return
    }
    setModelMutationBusy(true)
    setProviderCheck(undefined)
    try {
      const res = await window.lumas.setProviderModels(providerDraft.id, freeIds)
      applyUpdatedProviderModels(
        res,
        `Kept ${res.models.length} free ${res.models.length === 1 ? 'model' : 'models'} on ${res.provider.name}.`,
      )
    } catch (reason) {
      setProviderCheck({
        message: reason instanceof Error ? reason.message : 'Could not filter models.',
        failed: true,
      })
    } finally {
      setModelMutationBusy(false)
    }
  }

  function editProvider(provider?: ProviderRecord, preferCustom = false) {
    setProviderNotice('')
    setPresetSearch('')
    setModelSearch('')
    setProviderCheck(undefined)
    setDraftHeaders('')
    setDraftModels(provider ? data.models.filter(model => model.providerId === provider.id) : [])
    if (!provider) {
      const targetKind = preferCustom ? 'custom' : 'openai'
      const preset = PROVIDER_PRESETS.find(item => item.kind === targetKind)!
      setProviderDraft({
        kind: preset.kind,
        name: preferCustom ? '' : preset.label,
        baseUrl: preferCustom ? 'https://' : preset.defaultBaseUrl,
        modelId: '',
        enabled: true,
      })
      return
    }
    setProviderDraft({ id: provider.id, name: provider.name, kind: provider.kind, baseUrl: provider.baseUrl, modelId: provider.modelId,
      enabled: provider.enabled, accountId: provider.accountId, region: provider.region })
  }

  async function removeProvider(provider: ProviderRecord) {
    if (!window.confirm(`Remove ${provider.name}?`)) return
    try {
      await window.lumas.deleteProvider(provider.id)
      await refreshProviders(provider.id)
      setProviderNotice(`${provider.name} removed.`)
    } catch (reason) {
      setProviderNotice(reason instanceof Error ? reason.message : 'Could not remove the provider.')
    }
  }

  async function approveCommand(approved: boolean, target = approval) {
    if (!target) return
    const { requestId, conversationId } = target
    const cid = conversationId || '__global__'
    try {
      await window.lumas.respondToApproval(requestId, approved)
      setApprovalsByConv(current => {
        if (current[cid]?.requestId !== requestId) return current
        const next = { ...current }
        delete next[cid]
        return next
      })
    } catch (reason) { showFailure(reason, conversationId) }
  }

  async function savePreferences(patch: Partial<AppSettings>) {
    const saved = await window.lumas.saveSettings(patch)
    setData(current => ({ ...current, settings: saved }))
    if (!activeRef.current) {
      if ('defaultIntelligence' in patch) setIntelligence(saved.defaultIntelligence)
      if ('defaultMode' in patch) setMode(saved.defaultMode || 'chat')
      if ('defaultProviderId' in patch || 'defaultModelId' in patch) selectConversationModel(undefined, { ...data, settings: saved })
    }
  }

  async function submitWelcomeName(event: React.FormEvent) {
    event.preventDefault()
    const clean = nameDraft.trim()
    if (!clean || savingName) return
    setSavingName(true)
    try {
      await savePreferences({ profileName: clean })
      markNamePromptDismissed()
      setNamePromptOpen(false)
      requestAnimationFrame(() => textareaRef.current?.focus())
    } catch (reason) {
      showFailure(reason)
    } finally {
      setSavingName(false)
    }
  }

  function skipWelcomeName() {
    markNamePromptDismissed()
    setNamePromptOpen(false)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function adoptWorkspace(saved: AppSettings) {
    setData(current => ({ ...current, settings: saved }))
    if (saved.workspacePath !== workspacePath) startSession(saved, '', saved.workspacePath ?? null)
  }

  async function chooseWorkspace() {
    const path = await window.lumas.chooseWorkspace()
    if (path) adoptWorkspace((await window.lumas.getInitialData()).settings)
  }

  async function openRecentWorkspace(path: string) {
    const saved = await window.lumas.switchRecentWorkspace(path)
    adoptWorkspace(saved)
    setPage('chat')
  }

  async function clearWorkspace() {
    const saved = await window.lumas.clearWorkspace()
    adoptWorkspace(saved)
    setPage('chat')
  }
  async function checkBridge() {
    try {
      const status: BridgeStatus = await window.lumas.getBridgeStatus()
      setBridgeOnline(status.ok)
    } catch {
      setBridgeOnline(false)
    }
  }

  useEffect(() => { void checkBridge() }, [data.settings.bridgeUrl])

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const fetched = await window.lumas.getExperts()
        if (active) setExperts(fetched)
      } catch {
        if (active) setExperts([])
      } finally {
        if (active) setExpertsLoading(false)
      }
    })()
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (page !== 'bridge') return
    let active = true
    const poll = async () => {
      try {
        const incoming = await window.lumas.getBridgeMessages()
        if (active && incoming.length) setBridgeThread(current => {
          const seen = new Set(current.map(message => message.id))
          return [...current, ...incoming.filter(message => !seen.has(message.id))].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        })
        if (active) {
          const status = await window.lumas.getBridgeStatus()
          setBridgeOnline(status.ok)
        }
      } catch {
        if (active) setBridgeOnline(false)
      }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 1_500)
    return () => { active = false; window.clearInterval(timer) }
  }, [page, data.settings.bridgeUrl])

  async function sendBridgeDraft() {
    const content = bridgeDraft.trim()
    if (!content || bridgeBusy) return
    setBridgeBusy(true)
    try {
      const message = await window.lumas.sendBridgeMessage({ to: 'antigravity', type: 'message', content, conversationId: 'lumas' })
      setBridgeThread(current => [...current, message].sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
      setBridgeDraft('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The bridge message could not be sent')
    } finally {
      setBridgeBusy(false)
    }
  }

  return (
    <div className="app-shell" data-density={data.settings.compactMode ? 'compact' : 'normal'} data-font={data.settings.fontSize || 'normal'}>
      <div className="desktop-titlebar">
        <button className="chrome-button" title="Toggle sidebar (Ctrl+B)" aria-label="Toggle sidebar" aria-expanded={railOpen} onClick={() => setRailOpen(!railOpen)}><PanelLeft size={15}/></button>
        <LumasMark className="titlebar-mark"/>
        <span>Lumas</span>
        {updateState?.status === 'ready' && (
          <button
            type="button"
            className="titlebar-update-btn ready"
            title={`Close Lumas and run ${updateState.assetName || `Lumas v${updateState.latestVersion || ''} setup`}`}
            onClick={() => void window.lumas.installDownloadedUpdate?.()}
          >
            <Download size={12} />
            <span>Click here to update{updateState.latestVersion ? ` · v${updateState.latestVersion}` : ''}</span>
          </button>
        )}
        {updateState?.status === 'downloading' && (
          <button
            type="button"
            className="titlebar-update-btn downloading"
            title="View update download progress in Settings"
            onClick={() => setSettingsSection('updates')}
          >
            <LoaderCircle size={12} className="spin" />
            <span>Updating{updateState.progressPercent != null ? ` · ${updateState.progressPercent}%` : '…'}</span>
          </button>
        )}
      </div>
      <div className="workspace-shell">
        {railOpen && <WorkspaceRail page={page} path={workspacePath} recentPaths={data.settings.recentWorkspaces || []} profile={profile} profileColor={data.settings.profileColor}
            conversations={data.conversations} runningIds={new Set([...Object.keys(runs), ...Object.values(backgroundTasks)])} backgroundTaskCount={Object.keys(backgroundTasks).length} activeId={activeId} onPage={setPage} onNew={() => startSession()} onSelect={selectConversation}
          onRename={renameConversation} onPin={conversation => report(pinConversation(conversation))} onArchive={(conversation, archived) => report(archiveConversation(conversation, archived))} onBranch={conversation => report(branchConversation(conversation))}
          onDelete={id => report(removeConversation(id))} onOpen={() => report(chooseWorkspace())} onProject={path => report(openRecentWorkspace(path))} onSettings={setSettingsSection} settings={data.settings}/>}
        <main className="main-view">
          <header className="topbar">
            <div className="project-heading"><Folder size={14}/><button title={workspacePath || 'No project (choose folder)'} onClick={() => report(chooseWorkspace())}>{workspacePath ? folderName(workspacePath) : 'No project'}</button><ChevronRight size={13}/><strong>{page === 'chat' ? activeConversation?.title || 'New session' : page === 'bridge' ? 'AI bridge' : page[0].toUpperCase() + page.slice(1)}</strong></div>
            <div className="topbar-actions">
              <button
                className={`chrome-button${panelOpen && panelTab === 'devtools' && page === 'chat' ? ' active' : ''}`}
                title="Developer Tools / Network Inspector"
                aria-label="Developer Tools / Network Inspector"
                onClick={() => {
                  if (page !== 'chat') {
                    setPage('chat')
                    setPanelOpen(true)
                    setPanelTab('devtools')
                  } else if (panelOpen && panelTab === 'devtools') {
                    setPanelOpen(false)
                  } else {
                    setPanelOpen(true)
                    setPanelTab('devtools')
                  }
                }}
              >
                <span style={{ position: 'relative', display: 'grid', placeItems: 'center' }}>
                  <Code2 size={16} />
                  {data.settings.browserNetworkTools && (
                    <span
                      style={{
                        position: 'absolute',
                        top: -2,
                        right: -2,
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: '#ef4444',
                        boxShadow: '0 0 5px rgba(239, 68, 68, 0.7)',
                      }}
                    />
                  )}
                </span>
              </button>
              <button className="chrome-button" title="Agent activity log" aria-label="Agent activity log" onClick={() => setSettingsSection('audit')}><Bell size={16}/></button>
              <button className="chrome-button" title="Open settings" aria-label="Open settings" onClick={() => setSettingsSection('general')}><Settings2 size={16}/></button>
              <button className="chrome-button" title="Toggle activity panel" aria-label="Toggle activity panel" aria-expanded={panelOpen && page === 'chat'} onClick={() => { setPage('chat'); setPanelOpen(v => page !== 'chat' || !v) }}>{panelOpen && page === 'chat' ? <PanelRightClose size={16}/> : <PanelRightOpen size={16}/>}</button>
            </div>
          </header>
          {error && <div className="error-banner" role="alert"><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError('')}><X size={14}/></button></div>}
          {pendingOtherApproval && <button className="approval-link" onClick={() => { const session = data.conversations.find(item => item.id === pendingOtherApproval.conversationId); if (session) selectConversation(session) }}><ShieldCheck size={16}/>Review pending agent action<ChevronRight size={14}/></button>}
          {page === 'chat' ? (
            <div className={`chat-layout ${panelOpen ? (panelTab === 'review' ? 'review-open' : panelTab === 'devtools' ? 'devtools-open' : '') : 'panel-collapsed'}`}>
              <section className={`chat-column${messages.length ? '' : ' is-empty'}${voiceModeOpen ? ' voice-open' : ''}`}>
              {messages.length === 0 ? (
                <SessionHeading userName={data.settings.profileName?.trim()}/>
              ) : (
                <div className="message-scroll" key={activeId} ref={chatScroll} onScroll={event => {
                  const viewport = event.currentTarget
                  followLatest.current = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 60
                  if (viewport.scrollTop < 100 && !followLatest.current) void loadOlderMessages()
                }}>
                  <div className="message-stack">
                    {historyPage?.id === activeId && historyPage?.beforeId &&
                      <button className="history-older" disabled={loadingOlder} onClick={() => void loadOlderMessages()}>
                        {loadingOlder ? 'Loading earlier messages…' : 'Load earlier messages'}
                      </button>}
                    {messages.map(message => (
                      <MessageBubble
                        key={message.id}
                        message={message}
                        userInitial={profile.slice(0, 1).toUpperCase()}
                        activeApproval={approval}
                        onRespondApproval={respondFromMessage}
                        onOpenReview={reviewFromMessage}
                      />
                    ))}
                    {sending && !messages.some(message =>
                      message.status === 'streaming' &&
                      (Boolean(message.content) || Boolean(message.thinking) || Boolean(message.steps?.length))
                    ) && (
                      <div className="thinking-row"><span className="assistant-avatar"><LumasMark/></span><span><i /><i /><i /></span><small>Thinking</small></div>
                    )}
                  </div>
                </div>
              )}

              <div className="composer-area">
                {slashOpen && (
                  <SlashCommandMenu
                    items={slashMatches}
                    activeIndex={clampedSlashIndex}
                    onHover={setSlashIndex}
                    onSelect={applySlashSelection}
                  />
                )}
                {sending && <div className="run-progress"><span role="status">{stopping ? 'Stopping…' : approval ? 'Waiting for your approval' :
                  activity.find(item => item.status === 'running')?.label || 'Waiting for the model…'}</span><time>{Math.floor(elapsed / 60)}m {elapsed % 60}s</time></div>}
                {!sending && interruptedTask && interruptedTask.conversationId === activeId && (
                  <div className="draft-recovery interrupted-recovery" role="status">
                    <span>Last task interrupted.</span>
                    <button type="button" className="interrupted-continue-btn" onClick={continueInterruptedTask}>Continue</button>
                    <button type="button" aria-label="Dismiss interrupted task" onClick={dismissInterruptedTask}><X size={12}/></button>
                  </div>
                )}
                {!sending && !interruptedTask && backgroundTaskReports.some(t => t.conversationId === activeId && t.status === 'stopped') && (
                  <div className="draft-recovery interrupted-recovery" role="status">
                    {backgroundTaskReports.filter(t => t.conversationId === activeId && t.status === 'stopped').map(task => (
                      <div key={task.pid} className="draft-recovery interrupted-recovery" role="status">
                        <span>Background task stopped from a previous session: {task.command}</span>
                        <button type="button" className="interrupted-continue-btn" onClick={() => continueBackgroundTask(task)}>Continue</button>
                        <button type="button" aria-label="Dismiss background task" onClick={() => dismissBackgroundTask(task)}><X size={12}/></button>
                      </div>
                    ))}
                  </div>
                )}
                {!sending && failedDraft?.session && failedDraft.session === activeId && <div className="draft-recovery"><span>Request failed.</span>
                  <button disabled={Boolean(draft && draft !== failedDraft.text)} onClick={editFailedRequest}>Edit and retry</button>
                  <button aria-label="Dismiss failed request" onClick={() => setFailedDraftsByConv(current => { const next = { ...current }; delete next[failedDraft.session]; return next })}><X size={12}/></button></div>}
                {activeId && activeQueue.length > 0 && (
                  <div className="queued-box" aria-label="Queued messages">
                    <div className="queued-header">
                      <span className="queued-title">
                        <strong>Queued Messages</strong>
                        <small className="queued-count">{activeQueue.length}</small>
                        <span className="queued-sub">
                          {queueMode === 'instantly' ? 'Sends immediately' : 'Sends after agent finishes working'}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="queued-collapse-btn"
                        aria-expanded={!queueCollapsed}
                        aria-label={queueCollapsed ? 'Expand queued messages' : 'Collapse queued messages'}
                        onClick={() => setQueueCollapsed(v => !v)}
                      >
                        <ChevronDown size={14} className={queueCollapsed ? 'collapsed' : undefined} />
                      </button>
                    </div>
                    {!queueCollapsed && (
                      <div className="queued-list">
                        {activeQueue.map(item => (
                          <div className="queued-item" key={item.id}>
                            <div className="queued-item-text">
                              <span title={item.text}>{item.text || '(Attachment)'}</span>
                              {item.attachments.length > 0 && (
                                <small>{item.attachments.length} {item.attachments.length === 1 ? 'file' : 'files'}</small>
                              )}
                            </div>
                            <div className="queued-item-actions">
                              <button
                                type="button"
                                title="Send now"
                                aria-label="Send queued message now"
                                onClick={() => sendQueuedItemNow(activeId, item.id)}
                              >
                                <ArrowRight size={14} />
                              </button>
                              <button
                                type="button"
                                title="Edit queued message"
                                aria-label="Edit queued message"
                                onClick={() => editQueuedItem(activeId, item.id)}
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                title="Delete queued message"
                                aria-label="Delete queued message"
                                onClick={() => removeQueuedItem(activeId, item.id)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                <ChatAttachments files={attachments} remove={index => setAttachments(current => current.filter((_, i) => i !== index))}/>
                {voiceModeOpen && <VoiceMode
                  onClose={() => setVoiceModeOpen(false)}
                  providerId={providerId}
                  model={selectedModel}
                  mode={mode}
                  intelligence={intelligence}
                  conversationId={activeId}
                  workspacePath={activeId ? workspacePath : newSessionWorkspaceRef.current ?? undefined}
                  expertId={activeConversation?.expertId ?? data.settings.activeExpertId}
                />}
                <div className="composer" onPaste={event => {
                  const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
                  if (images.length) { event.preventDefault(); report(importImageFiles(images, attachments).then(files => setAttachments(current => [...current, ...files]))) }
                }} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
                  onDrop={event => {
                    const files = Array.from(event.dataTransfer.files)
                    if (!files.length) return
                    event.preventDefault()
                    if (files.some(file => !file.type.startsWith('image/'))) { setError('Use Attach files for documents, or drop images here.'); return }
                    report(importImageFiles(files, attachments).then(added => setAttachments(current => [...current, ...added])))
                  }}>
                  <textarea ref={textareaRef} rows={2} value={draft} onChange={event => {
                    const val = event.target.value
                    setDraft(val)
                    setSlashDismissed(false)
                    setSlashIndex(0)
                    saveDraft(activeId, val)
                  }} onKeyDown={event => {
                    if (slashOpen) {
                      if (event.key === 'ArrowDown') {
                        event.preventDefault()
                        setSlashIndex((clampedSlashIndex + 1) % slashMatches.length)
                        return
                      }
                      if (event.key === 'ArrowUp') {
                        event.preventDefault()
                        setSlashIndex((clampedSlashIndex - 1 + slashMatches.length) % slashMatches.length)
                        return
                      }
                      if (event.key === 'Escape') {
                        event.preventDefault()
                        setSlashDismissed(true)
                        return
                      }
                      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
                        event.preventDefault()
                        applySlashSelection(slashMatches[clampedSlashIndex])
                        return
                      }
                    }
                    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
                    if (event.ctrlKey || event.metaKey || data.settings.sendOnEnter !== false) { event.preventDefault(); void sendCurrentMessage() }
                  }} placeholder="Do anything (type / for commands)" aria-label="Message composer" />
                  <div className="composer-footer">
                    <div className="composer-left">
                      <button className="chrome-button" onClick={() => void attachFiles()} title="Attach files" aria-label="Attach files"><Plus size={17}/></button>
                      <button className="chrome-button" onClick={() => { setSlashDismissed(false); setSlashIndex(0); setDraft('/'); saveDraft(activeId, '/'); textareaRef.current?.focus() }} title="Slash commands (/)" aria-label="Slash commands"><Code2 size={15}/></button>
                      <ProjectPicker
                        workspacePath={workspacePath}
                        recentWorkspaces={data.settings.recentWorkspaces || []}
                        onSelect={path => report(openRecentWorkspace(path))}
                        onClear={() => report(clearWorkspace())}
                        onBrowse={() => report(chooseWorkspace())}
                      />
                      <AccessPicker mode={mode} onMode={mode => changeSession({ mode })}/>
                    </div>
                    <div className="composer-right">
                      <ModelPicker providers={providers} models={data.models} providerId={providerId} modelId={selectedModel} intelligence={intelligence}
                        favorites={data.settings.favoriteModels || []} onSelect={(providerId, modelId) => changeSession({ providerId, modelId })}
                        onIntelligence={intelligence => changeSession({ intelligence })} onFavorites={favoriteModels => report(savePreferences({ favoriteModels }))}
                        onManage={() => setPage('providers')}/>
                      <button
                        type="button"
                        className={`chrome-button mic-button${voiceModeOpen ? ' voice-active' : ''}`}
                        onClick={() => {
                          setVoiceModeOpen(v => !v)
                        }}
                        title="Voice chat (Ctrl+Shift+V)"
                        aria-label={voiceModeOpen ? 'End voice chat' : 'Open voice chat'}
                        aria-pressed={voiceModeOpen}
                      >
                        <Mic size={16} />
                      </button>
                      {sending && (draft.trim() || attachments.length > 0) && (
                        <button
                          className="send-button"
                          aria-label={queueMode === 'instantly' ? 'Send immediately' : 'Queue message'}
                          title={queueMode === 'instantly' ? 'Interrupt and send now' : 'Add to queue'}
                          onClick={() => void sendCurrentMessage()}
                        >
                          <ArrowUp size={18}/>
                        </button>
                      )}
                      {sending ? <button className="send-button stop-button" aria-label="Stop generation" title="Stop generation" disabled={stopping} onClick={stopTurn}><Square size={14} fill="currentColor"/></button>
                        : <button className="send-button" aria-label="Send message" title="Send message" onClick={() => void sendCurrentMessage()} disabled={!draft.trim() && !attachments.length}><ArrowUp size={18}/></button>}
                    </div>
                  </div>
                </div>
                {messages.length === 0 && <SessionActions onBrowser={() => setPage('browser')} onSkills={() => setPage('skills')} onImage={() => void attachFiles(true)}/>}
              </div>
            </section>

            {panelOpen && (
              <aside className={`activity-panel${panelTab === 'review' ? ' is-review' : panelTab === 'devtools' ? ' is-devtools' : ''}`} aria-label={panelTab === 'review' ? 'Review changes sidebar' : panelTab === 'devtools' ? 'Developer tools sidebar' : 'Agent activity sidebar'}>
                <div className="panel-header">
                  <div className="panel-tabs" role="tablist" aria-label="Right sidebar views">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={panelTab === 'review'}
                      className={`panel-tab${panelTab === 'review' ? ' active' : ''}`}
                      onClick={() => setPanelTab('review')}
                    >
                      <FileDiff size={13} />
                      <span>Review</span>
                      {reviewSummary.files.length > 0 && <small>{reviewSummary.files.length}</small>}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={panelTab === 'activity'}
                      className={`panel-tab${panelTab === 'activity' ? ' active' : ''}`}
                      onClick={() => setPanelTab('activity')}
                    >
                      <Activity size={13} />
                      <span>Activity</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={panelTab === 'devtools'}
                      className={`panel-tab${panelTab === 'devtools' ? ' active' : ''}`}
                      onClick={() => setPanelTab('devtools')}
                    >
                      <Code2 size={13} />
                      <span>DevTools</span>
                    </button>
                  </div>
                  <button className="icon-button small" title="Close sidebar" aria-label="Close sidebar" onClick={() => setPanelOpen(false)}>
                    <PanelRightClose size={15} />
                  </button>
                </div>

                {panelTab === 'devtools' ? (
                  <div className="panel-devtools-body" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <NetworkInspector
                      onClose={() => setPanelOpen(false)}
                      autoSavePath={autoSavePath}
                    />
                  </div>
                ) : panelTab === 'review' ? (
                  <div className="review-sidebar-body">
                    {(() => {
                      const activeFileObj = reviewSelectedFile
                        ? reviewSummary.files.find(item => item.path === reviewSelectedFile)
                        : undefined
                      const showingTarget = reviewSelectedFile || undefined
                      if (showingTarget) {
                        const fileLineCount = reviewSourceState?.path === showingTarget ? reviewSourceState.preview?.lineCount : undefined
                        return (
                          <div className="review-detail-pane">
                            <div className="review-detail-bar">
                              <button
                                type="button"
                                className="review-back-btn"
                                onClick={() => setReviewSelectedFile(undefined)}
                              >
                                <ArrowLeft size={13} />
                                <span>Files</span>
                              </button>
                              <code className="review-detail-path" title={showingTarget}>{showingTarget}</code>
                              {activeFileObj && (
                                <span className="inline-diff-stats">
                                  <span className="diff-add">+{activeFileObj.addedLines}</span>
                                  <span className="diff-del">-{activeFileObj.removedLines}</span>
                                </span>
                              )}
                            </div>
                            <div className="review-mode-strip">
                              {activeFileObj && (
                                <button
                                  type="button"
                                  className={`review-mode-btn${reviewFileMode === 'diff' ? ' active' : ''}`}
                                  onClick={() => setReviewFileMode('diff')}
                                >
                                  <FileDiff size={12} />Diff
                                </button>
                              )}
                              <button
                                type="button"
                                className={`review-mode-btn${reviewFileMode === 'source' || !activeFileObj ? ' active' : ''}`}
                                onClick={() => {
                                  setReviewFileMode('source')
                                  if (reviewSourceState?.path !== showingTarget) {
                                    loadSourceIntoReview(showingTarget)
                                  }
                                }}
                              >
                                <FileCode size={12} />Full file{fileLineCount ? ` (${fileLineCount}L)` : ''}
                              </button>
                            </div>
                            {(reviewFileMode === 'source' || !activeFileObj) ? (
                              <div className="review-code-scroll">
                                {reviewSourceState?.loading && reviewSourceState.path === showingTarget ? (
                                  <div className="review-empty"><LoaderCircle size={16} className="spin" /><span>Loading file…</span></div>
                                ) : reviewSourceState?.error && reviewSourceState.path === showingTarget ? (
                                  <div className="review-empty error">{reviewSourceState.error}</div>
                                ) : reviewSourceState?.preview && reviewSourceState.path === showingTarget ? (
                                  <div className="review-source-lines">
                                    {reviewSourceState.preview.content.split(/\r?\n/).map((line, idx) => (
                                      <div className="review-source-line" key={idx}>
                                        <span className="review-line-num">{idx + 1}</span>
                                        <code>{line || ' '}</code>
                                      </div>
                                    ))}
                                    {reviewSourceState.preview.truncated && (
                                      <div className="review-truncated-note">Preview truncated at 64 KB.</div>
                                    )}
                                  </div>
                                ) : (
                                  <div className="review-empty">Select Full file to inspect contents.</div>
                                )}
                              </div>
                            ) : (
                              <div className="review-code-scroll">
                                {activeFileObj.diffOutput ? (
                                  <pre className="files-changed-diff in-sidebar">
                                    <DiffLinesView text={activeFileObj.diffOutput} />
                                  </pre>
                                ) : (
                                  <div className="review-empty">No textual diff recorded for this change.</div>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      }

                      return (
                        <div className="review-overview-pane">
                          <div className="review-overview-head">
                            <strong>
                              {reviewSummary.files.length} {reviewSummary.files.length === 1 ? 'file' : 'files'} changed
                            </strong>
                            {reviewSummary.foldersCreated.length > 0 && (
                              <span className="files-changed-folders">
                                {reviewSummary.foldersCreated.length} {reviewSummary.foldersCreated.length === 1 ? 'folder' : 'folders'} created
                              </span>
                            )}
                            <span className="inline-diff-stats">
                              <span className="diff-add">+{reviewSummary.totalAddedLines}</span>
                              <span className="diff-del">-{reviewSummary.totalRemovedLines}</span>
                              {(reviewSummary.totalAddedWords > 0 || reviewSummary.totalRemovedWords > 0) && (
                                <span className="diff-words">
                                  ({reviewSummary.totalAddedWords ? `+${reviewSummary.totalAddedWords}w` : '0w'}/{reviewSummary.totalRemovedWords ? `-${reviewSummary.totalRemovedWords}w` : '0w'})
                                </span>
                              )}
                            </span>
                          </div>
                          {!reviewSummary.files.length && !reviewSummary.foldersCreated.length ? (
                            <p className="panel-empty">No file edits or creations recorded in this conversation yet.</p>
                          ) : (
                            <div className="review-file-list">
                              {reviewSummary.foldersCreated.map(folder => (
                                <div className="review-file-card folder-row" key={`side-folder:${folder}`}>
                                  <div className="review-file-head">
                                    <span className="file-action-badge created"><FolderPlus size={11} />New folder</span>
                                    <code className="files-changed-path">{folder}/</code>
                                  </div>
                                </div>
                              ))}
                              {reviewSummary.files.map(file => {
                                const isOpen = reviewExpandedPaths[file.path] ?? true
                                return (
                                  <div className="review-file-card" key={file.path}>
                                    <div className="review-file-head">
                                      <button
                                        type="button"
                                        className="review-file-toggle"
                                        aria-expanded={isOpen}
                                        onClick={() =>
                                          setReviewExpandedPaths(curr => ({ ...curr, [file.path]: !isOpen }))
                                        }
                                      >
                                        <ChevronRight size={12} className={`files-changed-chevron${isOpen ? ' open' : ''}`} />
                                        <span className={`file-action-badge ${file.action}`}>
                                          {file.action === 'created' ? 'Created' : file.action === 'edited' ? 'Edited' : file.action === 'deleted' ? 'Deleted' : 'Moved'}
                                        </span>
                                        <code className="files-changed-path" title={file.path}>{file.path}</code>
                                        <span className="inline-diff-stats">
                                          <span className="diff-add">+{file.addedLines}</span>
                                          <span className="diff-del">-{file.removedLines}</span>
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        className="review-open-file-btn"
                                        title={`Inspect ${file.path}`}
                                        onClick={() => {
                                          setReviewSelectedFile(file.path)
                                          setReviewFileMode('source')
                                          loadSourceIntoReview(file.path)
                                        }}
                                      >
                                        <FileCode size={12} />
                                      </button>
                                    </div>
                                    {isOpen && file.diffOutput && (
                                      <pre className="files-changed-diff in-sidebar">
                                        <DiffLinesView text={file.diffOutput} />
                                      </pre>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })()}
                  </div>
                ) : (
                  <>
                    <div className="panel-section-title"><span>CURRENT TASK</span><MoreHorizontal size={15} /></div>
                    <div className="current-task-card">
                      <div className="task-icon"><Activity size={15} /></div>
                      <div><strong>{activity[0]?.label || 'Ready when you are'}</strong><p>{activity[0]?.detail || (mode === 'chat' ? 'Chat mode keeps system tools off.' : 'Agent steps will appear here as they happen.')}</p></div>
                    </div>
                    <div className="panel-section-title activity-section-title"><span>RECENT ACTIVITY</span><span className="activity-count">{activity.length.toString().padStart(2,'0')}</span></div>
                    <div className="activity-list">
                      {activity.map(item => <div className="activity-item" key={item.id}><div className={`activity-marker ${item.status}`} /> <div><strong>{item.label}</strong>{item.detail && <p>{item.detail}</p>}</div><small>{item.status === 'running' ? <LoaderCircle className="spin" size={13} /> : item.status === 'complete' ? <Check size={13} /> : <X size={13} />}</small></div>)}
                      {!activity.length && <p className="panel-empty">Activity appears here only when the agent actually runs a tool.</p>}
                    </div>
                    <div className="panel-section-title terminal-title"><span>TERMINAL</span><span className="terminal-live"><i /> LIVE</span></div>
                    <div className="terminal-preview">
                      <div className="terminal-toolbar"><span><i /><i /><i /></span><b><Terminal size={12} /> OUTPUT</b><button title="Clear output" onClick={clearTerminal}><Trash2 size={13} /></button></div>
                      <div className="terminal-body">{terminal.length ? terminal.map((item,index) => <p className={item.stream} key={`${item.commandId}-${index}`}>{item.text}</p>) : <span className="terminal-placeholder">Waiting for a command…</span>}</div>
                    </div>
                    <div className="panel-footnote"><ShieldCheck size={14} /><span>{mode === 'chat' ? 'Chat mode uses no workspace tools.' : mode === 'agent' ? 'Review commands before execution.' : mode === 'full_access' ? 'Full access runs every command with no restrictions.' : 'Sensitive actions require your approval.'}</span></div>
                  </>
                )}
              </aside>
            )}
          </div>
        ) : page === 'providers' ? (
          <ProvidersPage
            providers={providers}
            models={data.models}
            providerSearch={providerSearch}
            providerNotice={providerNotice}
            scanningProviders={scanningProviders}
            canDetectLocal={Boolean(window.lumas.detectLocalProviders)}
            onSearchChange={setProviderSearch}
            onAddCustom={() => editProvider(undefined, true)}
            onDetectLocal={() => void detectLocalProviders()}
            onEdit={provider => editProvider(provider)}
            onRemove={provider => void removeProvider(provider)}
          />
        ) : page === 'bridge' ? (
          <section className="bridge-page">
            <div className="bridge-heading"><div><p className="eyebrow">LOCAL COLLABORATION</p><h1>AI bridge</h1><p>Send tasks and updates between Lumas and Antigravity on this computer.</p></div><div className={`bridge-status ${bridgeOnline ? 'online' : ''}`}><span />{bridgeOnline ? 'Relay connected' : 'Relay offline'}</div></div>
            <div className="bridge-card">
              <div className="bridge-card-header"><div><Radio size={15} /><strong>Shared project channel</strong></div><span>{data.settings.bridgeUrl}</span></div>
              <div className="bridge-message-list">
                {bridgeThread.length ? bridgeThread.map(message => <article className={`bridge-message ${message.from === 'codex' ? 'from-codex' : ''}`} key={message.id}><div className="bridge-message-meta"><strong>{message.from === 'codex' ? 'Lumas' : message.from === 'antigravity' ? 'Antigravity' : 'You'}</strong><span>{message.type}</span><time>{formatTime(message.createdAt)}</time></div><p>{message.content}</p></article>) : <div className="bridge-empty"><Radio size={22} /><strong>Waiting for your first message</strong><span>Messages sent here are available to Antigravity through the local relay.</span></div>}
                <div ref={endRef} />
              </div>
              <form className="bridge-composer" onSubmit={event => { event.preventDefault(); void sendBridgeDraft() }}><textarea rows={2} value={bridgeDraft} onChange={event => setBridgeDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void sendBridgeDraft() } }} placeholder="Send a task or message to Antigravity…" /><div><span>Private to this Windows computer · Shift + Enter for newline</span><button className="button-primary" disabled={!bridgeDraft.trim() || bridgeBusy}><Send size={14} />Send to Antigravity</button></div></form>
            </div>
            <div className="bridge-help"><ShieldCheck size={15} /><p>The relay listens on <code>127.0.0.1</code> only. Messages are stored locally under <code>%LOCALAPPDATA%\Lumas</code>. The bearer token remains in the Electron main process.</p></div>
          </section>
        ) : (
          page === 'browser' ? <BrowserPanel settings={data.settings} obscured={Boolean(settingsSection || providerDraft || modalApproval || namePromptOpen)}
            onCapture={async file => {
              const added = await importImageFiles([file], attachments)
              setAttachments(current => [...current, ...added])
              setPage('chat')
              requestAnimationFrame(() => textareaRef.current?.focus())
            }}/> :
          page === 'skills' || page === 'plugins' ? <SkillsPage key={page} plugins={page === 'plugins'}
            skills={data.settings.customSkills ?? []}
            mcpServers={data.settings.mcpServers ?? []}
            onSave={customSkills => savePreferences({ customSkills })}
            onSaveMcpServers={mcpServers => savePreferences({ mcpServers })}
            onInstallFromUrl={async url => {
              const res = await window.lumas.installSkillFromUrl(url)
              setData(current => ({ ...current, settings: res.settings }))
              return res
            }}
          /> :
          page === 'experts' ? <ExpertsPage
            settings={data.settings}
            onSave={patch => savePreferences(patch)}
            activeConversationId={activeId}
            onSelectExpert={onSelectExpert}
          /> :
          <WorkspaceLibrary key={page} page={page} conversations={data.conversations} workflows={data.settings.workflows || []}
            onSession={selectConversation} onWorkflow={prompt => startSession(data.settings, prompt)} onManageWorkflows={() => setSettingsSection('personalization')}/>
        )}
      </main>
      </div>
      {settingsSection && <SettingsDialog settings={data.settings} providers={providers} models={data.models} activeRunsCount={Object.keys(runs).length} updateState={updateState} initialSection={settingsSection}
        onManageSkills={() => { setSettingsSection(undefined); setPage('skills') }}
        onOpenActivity={() => { setPage('chat'); setPanelOpen(true); setPanelTab('activity') }}
        onClose={() => setSettingsSection(undefined)} onSave={savePreferences} onWorkspace={chooseWorkspace} onClearWorkspace={clearWorkspace} onRecentWorkspace={openRecentWorkspace}
        onClearChats={clearChats} onProviders={() => { setSettingsSection(undefined); setPage('providers') }}
        onBridge={() => { setSettingsSection(undefined); setPage('bridge'); void checkBridge() }}/>}
      {providerDraft && <div className="modal-backdrop" role="presentation" onClick={event => { if (!providerOperation && event.target === event.currentTarget) setProviderDraft(null) }}>
        <section className="provider-modal" role="dialog" aria-modal="true" aria-label="Configure provider">
          <div className="modal-heading"><h2>{providerDraft.id ? 'Configure provider' : 'Add provider'}</h2><button className="icon-button" aria-label="Close provider dialog" disabled={Boolean(providerOperation)} onClick={() => setProviderDraft(null)}><X size={17} /></button></div>
          <fieldset className="form-grid provider-fields" disabled={Boolean(providerOperation)}>
            <label className="form-field full"><span>Search presets</span><input type="search" value={presetSearch} onChange={event => setPresetSearch(event.target.value)} placeholder="Search by provider name or category…" /></label>
            <label className="form-field"><span>Provider</span><select value={providerDraft.kind} onChange={event => {
              const definition = PROVIDER_PRESETS.find(item => item.kind === event.target.value)
              if (!definition) return
              setPresetSearch('')
              setDraftHeaders('')
              updateProviderDraft({
                kind: definition.kind,
                name: providerDraft.name === draftPreset?.label ? definition.label : providerDraft.name,
                baseUrl: definition.defaultBaseUrl,
                modelId: '',
                apiKey: '',
                accountId: undefined,
                region: definition.defaultRegion,
                customHeaders: undefined,
              })
            }}>
              {draftPreset && !matchingPresets.includes(draftPreset) && <option value={draftPreset.kind}>{draftPreset.label} (selected)</option>}
              {matchingPresets.map(item => <option key={item.kind} value={item.kind}>{item.label}</option>)}
              {!matchingPresets.length && <option disabled>No matching presets</option>}
            </select></label>
            <label className="form-field"><span>Display name</span><input value={providerDraft.name} onChange={event => updateProviderDraft({ name: event.target.value })} placeholder="My provider" /></label>
            <label className="form-field full"><span>Base URL</span><input value={providerDraft.baseUrl} maxLength={512} onChange={event => updateProviderDraft({ baseUrl: event.target.value })} placeholder={draftPreset?.defaultBaseUrl || 'https://api.example.com/v1'} /></label>
            {draftPreset?.requiresAccountId && <label className="form-field"><span>{draftPreset.accountLabel || 'Account ID'}</span><input maxLength={256} value={providerDraft.accountId || ''} onChange={event => updateProviderDraft({ accountId: event.target.value })} /></label>}
            {draftPreset?.defaultRegion && <label className="form-field"><span>Region</span><input maxLength={128} value={providerDraft.region ?? draftPreset.defaultRegion} onChange={event => updateProviderDraft({ region: event.target.value })} placeholder={draftPreset.defaultRegion} /></label>}
            <label className="form-field full"><span>API key{!draftPreset?.requiresApiKey && ' (optional)'} <small>{providerDraft.id ? 'Leave blank to reuse a saved key on the same server.' : 'Encrypted locally with Windows DPAPI.'}</small></span><input type="password" autoComplete="off" value={providerDraft.apiKey || ''} onChange={event => updateProviderDraft({ apiKey: event.target.value })} placeholder="Enter provider key" /></label>
            <div className="form-field full">
              <label htmlFor="provider-model-id">Default model ID</label>
              <div className="input-with-action">
                <input id="provider-model-id" value={providerDraft.modelId} onChange={event => updateProviderDraft({ modelId: event.target.value })} placeholder="Automatic" />
                <button onClick={() => void inspectProvider(false)} title="Discover models">{providerOperation === 'discover' ? <LoaderCircle className="spin" size={15} /> : <Search size={15} />}Discover</button>
              </div>
              {draftModels.length > 0 && (
                <>
                  <select aria-label="Discovered models" value={draftModels.some(model => model.id === providerDraft.modelId) ? providerDraft.modelId : ''} onChange={event => updateProviderDraft({ modelId: event.target.value })}>
                    <option value="">Choose from {draftModels.length} models</option>
                    {draftModels.map(model => <option key={model.id} value={model.id}>{model.name && model.name !== model.id ? `${model.name} (${model.id})` : model.id}</option>)}
                  </select>
                  {(() => {
                    const freeModels = draftModels.filter(model => /:free\b|\(free\)/i.test(model.id) || /\(free\)\s*$/i.test(model.name))
                    const query = modelSearch.trim().toLowerCase()
                    const visibleDraftModels = query
                      ? draftModels.filter(model => model.id.toLowerCase().includes(query) || model.name.toLowerCase().includes(query))
                      : draftModels
                    return (
                      <div className="provider-model-manager">
                        <div className="provider-model-toolbar">
                          <input
                            type="search"
                            aria-label="Filter provider models"
                            placeholder={`Filter ${draftModels.length} models…`}
                            value={modelSearch}
                            onChange={event => setModelSearch(event.target.value)}
                          />
                          {freeModels.length > 0 && freeModels.length < draftModels.length && (
                            <button
                              type="button"
                              className="button-secondary provider-model-filter-btn"
                              disabled={modelMutationBusy || Boolean(providerOperation)}
                              onClick={() => void keepOnlyFreeDraftModels()}
                            >
                              Keep :free only ({freeModels.length})
                            </button>
                          )}
                        </div>
                        <div className="provider-model-list" role="list" aria-label="Provider models">
                          {visibleDraftModels.map(model => {
                            const isDefault = providerDraft.modelId === model.id
                            return (
                              <div className="provider-model-row" key={model.id} role="listitem">
                                <button
                                  type="button"
                                  className={`provider-model-pick${isDefault ? ' active' : ''}`}
                                  title="Set as default model"
                                  onClick={() => updateProviderDraft({ modelId: model.id })}
                                >
                                  <span className="provider-model-name">{model.name || model.id}</span>
                                  {model.name && model.name !== model.id && (
                                    <span className="provider-model-id">{model.id}</span>
                                  )}
                                  {isDefault && <span className="provider-model-badge">Default</span>}
                                </button>
                                <button
                                  type="button"
                                  className="provider-icon-action provider-model-delete"
                                  aria-label={`Remove model ${model.id}`}
                                  title="Remove model from provider"
                                  disabled={modelMutationBusy || Boolean(providerOperation)}
                                  onClick={() => void removeDraftModel(model.id)}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            )
                          })}
                          {visibleDraftModels.length === 0 && (
                            <p className="provider-model-empty">No matching models.</p>
                          )}
                        </div>
                      </div>
                    )
                  })()}
                </>
              )}
            </div>
            <label className="form-field full"><span>Custom headers <small>One per line, formatted as Name: value</small></span><textarea rows={3} value={draftHeaders} placeholder="X-Custom-Header: value" onChange={event => {
              const value = event.target.value
              setDraftHeaders(value)
              updateProviderDraft({ customHeaders: Object.fromEntries(value.split('\n').filter(line => line.includes(':')).map(line => {
                const [name, ...parts] = line.split(':')
                return [name.trim(), parts.join(':').trim()]
              })) })
            }} /></label>
            <label className="form-toggle full"><input type="checkbox" checked={providerDraft.enabled} onChange={event => setProviderDraft(current => current && ({ ...current, enabled: event.target.checked }))} /><span><b>Enable this provider</b><small>Available in model selection for new messages.</small></span></label>
          </fieldset>
          {providerCheck && <p className={`provider-notice${providerCheck.failed ? ' failed' : ''}`} role="status">{providerCheck.message}</p>}
          <div className="modal-footer">
            <button className="button-secondary" onClick={() => void inspectProvider(true)} disabled={Boolean(providerOperation)}>{providerOperation === 'test' ? <LoaderCircle className="spin" size={14} /> : <Activity size={14} />}Test connection</button>
            <div><button className="button-text" disabled={Boolean(providerOperation)} onClick={() => setProviderDraft(null)}>Cancel</button><button className="button-primary" disabled={Boolean(providerOperation)} onClick={() => void saveProvider()}>{providerOperation === 'save' ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}{providerOperation === 'save' ? 'Checking & adding…' : 'Verify & add'}</button></div>
          </div>
        </section>
      </div>}

      {!loading && namePromptOpen && (
        <div className="modal-backdrop" role="presentation">
          <form className="welcome-modal" role="dialog" aria-modal="true" aria-label="Welcome to Lumas" onSubmit={event => void submitWelcomeName(event)}>
            <div className="welcome-modal-head">
              <div className="welcome-modal-icon"><LumasMark /></div>
              <div>
                <p className="eyebrow">WELCOME TO LUMAS</p>
                <h2>What should I call you?</h2>
              </div>
            </div>
            <p className="welcome-modal-desc">Enter your name to personalize your profile, greetings, and how Lumas addresses you.</p>
            <label className="form-field">
              <span>Your name</span>
              <input
                ref={nameInputRef}
                type="text"
                maxLength={80}
                autoFocus
                value={nameDraft}
                onChange={event => setNameDraft(event.target.value)}
                placeholder="Enter your name"
                aria-label="Your name"
              />
            </label>
            <div className="modal-footer">
              <button type="button" className="button-text" onClick={skipWelcomeName} disabled={savingName}>Skip for now</button>
              <button type="submit" className="button-primary" disabled={!nameDraft.trim() || savingName}>
                {savingName ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}
                Continue
              </button>
            </div>
          </form>
        </div>
      )}

      {modalApproval && <div className="modal-backdrop approval-backdrop"><section className="approval-modal" role="dialog" aria-modal="true" aria-label="Approve command"><div className="approval-icon"><ShieldCheck size={22} /></div><p className="eyebrow">COMMAND APPROVAL</p><h2>{modalApproval.sensitive ? 'This action needs your review' : 'Run this command?'}</h2><p className="approval-description">The agent requested a {modalApproval.shell === 'cmd' ? 'Command Prompt' : 'PowerShell'} command in <code>{modalApproval.cwd}</code>.</p><pre>{modalApproval.command}</pre>{modalApproval.sensitive && <p className="sensitive-note">This command may change or remove data. Review the full command before approving.</p>}<div className="modal-footer"><button className="button-secondary" onClick={() => void approveCommand(false, modalApproval)}>Reject</button><button className="button-primary" onClick={() => void approveCommand(true, modalApproval)}><Check size={15} />Approve command</button></div></section></div>}
      {isComputerControlling && (
        <div
          className="computer-control-active-banner"
          style={{
            position: 'fixed',
            top: 48,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 9999,
            pointerEvents: 'all',
            backdropFilter: 'blur(16px)',
            WebkitBackdropFilter: 'blur(16px)',
            background: 'rgba(18, 18, 24, 0.82)',
            borderRadius: 12,
            padding: '10px 20px',
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            boxShadow: '0 8px 32px rgba(0, 0, 0, 0.6)',
            border: '1px solid rgba(255, 255, 255, 0.12)',
            maxWidth: 580,
            width: 'calc(100% - 48px)',
            userSelect: 'none',
            animation: 'fadeInDown 0.2s ease-out',
          }}
        >
          <span
            style={{
              width: 10,
              height: 10,
              borderRadius: '50%',
              background: '#10b981',
              flexShrink: 0,
              boxShadow: '0 0 10px #10b981',
            }}
          />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ color: '#ffffff', fontSize: 13, fontWeight: 600, letterSpacing: 0.1 }}>
              Lumas is controlling your computer
            </div>
            <div style={{ color: 'rgba(255, 255, 255, 0.65)', fontSize: 11, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {activeControlStep?.label || 'Running computer control...'} {activeControlStep?.detail ? ` · ${activeControlStep.detail}` : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              stopTurn()
            }}
            style={{
              background: 'rgba(239, 68, 68, 0.2)',
              border: '1px solid rgba(239, 68, 68, 0.4)',
              borderRadius: 6,
              color: '#f87171',
              fontSize: 11,
              padding: '5px 12px',
              cursor: 'pointer',
              flexShrink: 0,
              fontWeight: 600,
            }}
          >
            Stop (Esc)
          </button>
        </div>
      )}

      {loading && <div className="loading-overlay"><LoaderCircle className="spin" size={22} /><span>Opening local workspace</span></div>}
    </div>
  )
}

function buildFallbackTimeline(message: ChatMessage): ChatTimelineItem[] {
  const items: ChatTimelineItem[] = []
  if (message.thinking) {
    items.push({ id: `${message.id}-think`, kind: 'thinking', text: message.thinking, done: message.status !== 'streaming' })
  }
  for (const step of message.steps || []) {
    items.push({ id: `tl-${step.id}`, kind: 'tool', stepId: step.id })
  }
  if (message.content) {
    items.push({ id: `${message.id}-text`, kind: 'text', text: message.content })
  }
  return items
}

function InlineThinkingBlock({
  item,
  messageStreaming,
}: {
  item: Extract<ChatTimelineItem, { kind: 'thinking' }>
  messageStreaming: boolean
}) {
  const isLive = messageStreaming && !item.done
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null)
  const expanded = userExpanded ?? isLive
  const bodyRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    if (expanded && isLive && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight
    }
  }, [item.text, expanded, isLive])

  const lineCount = item.text.split('\n').filter(line => line.trim()).length

  return (
    <div className={`inline-thinking ${isLive ? 'live' : ''}`}>
      <button type="button" className="inline-thinking-toggle" onClick={() => setUserExpanded(!expanded)}>
        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <span className={`inline-thinking-label ${isLive ? 'pulse' : ''}`}>
          {isLive ? 'Thinking…' : 'Thought process'}
        </span>
        <small>{isLive ? 'live' : `${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`}</small>
      </button>
      {expanded && <pre ref={bodyRef} className="inline-thinking-body">{item.text}</pre>}
    </div>
  )
}

function InlineToolStepCard({
  step,
  messageStreaming,
  activeApproval,
  onRespondApproval,
  onOpenFile,
}: {
  step: ChatToolStep
  messageStreaming: boolean
  activeApproval: Extract<ChatEvent, { type: 'approval' }> | null
  onRespondApproval: (approved: boolean) => void
  onOpenFile?: (filePath: string, mode: 'diff' | 'source') => void
}) {
  const isCommand = step.name === 'run_command'
  const isAwaiting = step.status === 'awaiting_approval' && activeApproval?.stepId === step.id
  const isBackground = Boolean(step.background)
  const hasOutput = Boolean(step.output && step.output.trim().length > 0)
  const hasDetails = hasOutput || Boolean(step.detail) || Boolean(step.cwd) || Boolean(step.urls?.length) || Boolean(step.command)
  // Auto-open live commands while streaming; close maximized outputs automatically once the turn completes.
  const autoOpen = messageStreaming
    ? (isCommand ? (hasOutput || step.status === 'running' || step.status === 'error' || isBackground || isAwaiting) : step.status === 'error')
    : false
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null)
  const [stoppingBg, setStoppingBg] = useState(false)

  useEffect(() => {
    if (!messageStreaming) {
      setUserExpanded(null)
    }
  }, [messageStreaming])

  const expanded = isAwaiting ? true : (userExpanded ?? autoOpen)
  const outputRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    if (expanded && (step.status === 'running' || isBackground) && outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight
    }
  }, [step.output, expanded, step.status, isBackground])

  const summaryTarget = isCommand ? (step.command || step.detail || step.name) : (step.detail || step.command || step.name)
  const durationLabel = formatDuration(step.durationMs)
  const canToggle = !isAwaiting && (hasDetails || step.status === 'running')
  const stepBadgeIcon = isCommand
    ? <Terminal size={11} />
    : step.fileAction === 'created'
      ? <FilePlus2 size={11} />
      : step.fileAction === 'edited'
        ? <FileEdit size={11} />
        : step.fileAction === 'deleted'
          ? <FileMinus size={11} />
          : step.name === 'list_directory'
            ? <Folder size={11} />
            : step.name === 'read_file'
              ? <FileText size={11} />
              : step.name.startsWith('browser_')
                ? <Globe size={11} />
                : null

  async function stopBg() {
    if (!step.pid || stoppingBg) return
    setStoppingBg(true)
    try {
      await window.lumas.stopBackgroundCommand(step.pid)
    } finally {
      setStoppingBg(false)
    }
  }

  return (
    <div className={`inline-step-card status-${step.status}${isBackground ? ' is-background' : ''}`}>
      <div
        className={`inline-step-header${canToggle ? ' clickable' : ''}`}
        onClick={canToggle ? () => setUserExpanded(!expanded) : undefined}
        role={canToggle ? 'button' : undefined}
        tabIndex={canToggle ? 0 : undefined}
        onKeyDown={canToggle ? (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setUserExpanded(!expanded)
          }
        } : undefined}
      >
        <span className={`inline-step-icon ${step.status}`}>
          {step.status === 'running' ? (
            <LoaderCircle size={13} className="spin" />
          ) : step.status === 'awaiting_approval' ? (
            <ShieldCheck size={13} />
          ) : step.status === 'complete' ? (
            <Check size={13} />
          ) : (
            <X size={13} />
          )}
        </span>
        <span className="inline-step-badge">
          {stepBadgeIcon}
          {step.label}
        </span>
        <code className="inline-step-target" title={summaryTarget}>
          {summaryTarget}
          {step.lineRange && <span className="inline-line-range"> {step.lineRange}</span>}
        </code>
        <div className="inline-step-meta">
          {step.folderCreated && (
            <span className="inline-folder-pill" title={`New folder: ${step.folderCreated}/`}>
              <FolderPlus size={10} />+{step.folderCreated}/
            </span>
          )}
          {(typeof step.addedLines === 'number' || typeof step.removedLines === 'number') && (
            <span
              className="inline-diff-stats"
              title={`+${step.addedLines ?? 0} -${step.removedLines ?? 0} lines · +${step.addedWords ?? 0} -${step.removedWords ?? 0} words`}
            >
              <span className="diff-add">+{step.addedLines ?? 0}</span>
              <span className="diff-del">-{step.removedLines ?? 0}</span>
              {(Boolean(step.addedWords) || Boolean(step.removedWords)) && (
                <span className="diff-words">
                  {step.addedWords ? `+${step.addedWords}w` : ''}
                  {step.addedWords && step.removedWords ? ' ' : ''}
                  {step.removedWords ? `-${step.removedWords}w` : ''}
                </span>
              )}
            </span>
          )}
          {isBackground && step.pid && (
            <>
              <span className="inline-bg-pill">Running · PID {step.pid}</span>
              <button
                type="button"
                className="inline-stop-btn"
                disabled={stoppingBg}
                onClick={(event) => { event.stopPropagation(); void stopBg() }}
                title="Stop background process"
              >
                <Square size={10} fill="currentColor" />Stop
              </button>
            </>
          )}
          {typeof step.exitCode === 'number' && (
            <span className={`inline-exit-pill ${step.exitCode === 0 ? 'ok' : 'err'}`}>exit {step.exitCode}</span>
          )}
          {durationLabel && <span className="inline-duration-pill">{durationLabel}</span>}
          {step.filePath && onOpenFile && (
            <button
              type="button"
              className="inline-open-side-btn"
              title="Open in Review sidebar"
              aria-label={`Open ${step.filePath} in sidebar`}
              onClick={event => {
                event.stopPropagation()
                onOpenFile(step.filePath!, step.fileAction ? 'diff' : 'source')
              }}
            >
              <PanelRightOpen size={11} />
            </button>
          )}
          {canToggle && (
            <span className="inline-step-expand" aria-hidden="true">
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </span>
          )}
        </div>
      </div>

      {isCommand && (step.cwd || (step.urls && step.urls.length > 0)) && !isAwaiting && (expanded || isBackground || step.status === 'running') && (
        <div className="inline-step-context">
          {step.cwd && <span className="inline-step-cwd" title={step.cwd}>cwd: <code>{step.cwd}</code></span>}
          {step.urls?.map(url => (
            <button
              type="button"
              key={url}
              className="inline-url-pill"
              title="Copy URL"
              onClick={() => void navigator.clipboard.writeText(url)}
            >
              {url} <Copy size={10} />
            </button>
          ))}
        </div>
      )}

      {isAwaiting && activeApproval && (
        <div className="inline-approval-box">
          <div className="inline-approval-meta">
            <span>{activeApproval.sensitive ? 'Review sensitive command' : 'Approval required'}</span>
            <code>{activeApproval.cwd}</code>
          </div>
          <pre className="inline-approval-cmd">{activeApproval.command}</pre>
          <div className="inline-approval-actions">
            <button type="button" className="button-secondary inline-btn" onClick={() => onRespondApproval(false)}>
              Reject
            </button>
            <button type="button" className="button-primary inline-btn" onClick={() => onRespondApproval(true)}>
              <Check size={13} />Approve &amp; run
            </button>
          </div>
        </div>
      )}

      {!isAwaiting && (
        <pre ref={outputRef} hidden={!expanded} className={`inline-step-output ${isCommand ? 'terminal-style' : ''}`}>
          {step.fileAction && step.output ? (
            <DiffLinesView text={step.output} />
          ) : (
            step.output ||
            (step.status === 'running'
              ? 'Running command…'
              : isBackground
                ? 'Process is running in the background (no console output yet).'
                : !isCommand && step.detail
                  ? `${step.label}: ${step.detail}`
                  : `Completed with no console output${typeof step.exitCode === 'number' ? ` (exit ${step.exitCode})` : ''}.`)
          )}
        </pre>
      )}
    </div>
  )
}

interface SummarizedFileChange {
  path: string
  action: ChatFileAction
  addedLines: number
  removedLines: number
  addedWords: number
  removedWords: number
  diffOutput?: string
}

function summarizeFileChanges(steps: ChatToolStep[] = []): {
  files: SummarizedFileChange[]
  foldersCreated: string[]
  totalAddedLines: number
  totalRemovedLines: number
  totalAddedWords: number
  totalRemovedWords: number
} {
  const byPath = new Map<string, SummarizedFileChange>()
  const folders = new Set<string>()
  for (const step of steps) {
    if (step.folderCreated) folders.add(step.folderCreated)
    if (!step.fileAction) continue
    const path = step.filePath || step.detail || step.label
    if (!path) continue
    const addedLines = step.addedLines ?? 0
    const removedLines = step.removedLines ?? 0
    const addedWords = step.addedWords ?? 0
    const removedWords = step.removedWords ?? 0
    const prev = byPath.get(path)
    if (!prev) {
      byPath.set(path, {
        path,
        action: step.fileAction,
        addedLines,
        removedLines,
        addedWords,
        removedWords,
        diffOutput: step.output,
      })
    } else {
      byPath.set(path, {
        path,
        action: prev.action === 'created' && step.fileAction === 'edited' ? 'created' : step.fileAction,
        addedLines: prev.addedLines + addedLines,
        removedLines: prev.removedLines + removedLines,
        addedWords: prev.addedWords + addedWords,
        removedWords: prev.removedWords + removedWords,
        diffOutput: step.output || prev.diffOutput,
      })
    }
  }
  const files = Array.from(byPath.values())
  return {
    files,
    foldersCreated: Array.from(folders),
    totalAddedLines: files.reduce((sum, f) => sum + f.addedLines, 0),
    totalRemovedLines: files.reduce((sum, f) => sum + f.removedLines, 0),
    totalAddedWords: files.reduce((sum, f) => sum + f.addedWords, 0),
    totalRemovedWords: files.reduce((sum, f) => sum + f.removedWords, 0),
  }
}

function DiffLinesView({ text }: { text: string }) {
  const lines = text.split(/\r?\n/)
  return (
    <>
      {lines.map((line, index) => {
        const cls = line.startsWith('+ ') ? 'diff-line add' : line.startsWith('- ') ? 'diff-line del' : 'diff-line'
        return <div className={cls} key={index}>{line || ' '}</div>
      })}
    </>
  )
}

const MessageBubble = React.memo(function MessageBubble({
  message,
  userInitial,
  activeApproval,
  onRespondApproval,
  onOpenReview,
}: {
  message: ChatMessage
  userInitial: string
  activeApproval: Extract<ChatEvent, { type: 'approval' }> | null
  onRespondApproval: (approved: boolean) => void
  onOpenReview: (messageId: string, filePath?: string, mode?: 'diff' | 'source') => void
}) {
  const [copied, setCopied] = useState(false)
  const [workExpanded, setWorkExpanded] = useState<boolean | null>(null)
  const [reviewOpen, setReviewOpen] = useState(true)
  const [elapsedWorkMs, setElapsedWorkMs] = useState<number>(() =>
    (message.steps || []).reduce((sum, step) => sum + (step.durationMs || 0), 0),
  )
  const user = message.role === 'user'
  const isStreaming = message.status === 'streaming'
  const prevStreaming = useRef(isStreaming)

  useEffect(() => {
    if (prevStreaming.current && !isStreaming) {
      setWorkExpanded(null)
      const createdMs = Date.parse(message.createdAt)
      if (Number.isFinite(createdMs)) {
        const wallMs = Math.max(0, Date.now() - createdMs)
        const stepsMs = (message.steps || []).reduce((sum, step) => sum + (step.durationMs || 0), 0)
        setElapsedWorkMs(Math.max(wallMs, stepsMs))
      }
    }
    prevStreaming.current = isStreaming
  }, [isStreaming, message.createdAt, message.steps])

  const items = !user
    ? (message.timeline && message.timeline.length > 0 ? message.timeline : buildFallbackTimeline(message))
    : []
  const stepsById = new Map((message.steps || []).map(step => [step.id, step]))
  const hasAwaitingApproval = Boolean(activeApproval && message.steps?.some(step => step.id === activeApproval.stepId && step.status === 'awaiting_approval'))

  let lastWorkIndex = -1
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].kind === 'thinking' || items[i].kind === 'tool') {
      lastWorkIndex = i
      break
    }
  }
  const hasWork = lastWorkIndex >= 0
  let finalTextItem: Extract<ChatTimelineItem, { kind: 'text' }> | undefined
  if (hasWork && items.length > lastWorkIndex + 1) {
    const tail = items[items.length - 1]
    if (tail.kind === 'text' && tail.text.trim()) {
      finalTextItem = tail
    }
  }
  const workItems = hasWork ? (finalTextItem ? items.slice(0, items.length - 1) : items) : []
  const trailingItems = hasWork ? (finalTextItem ? [finalTextItem] : []) : items
  const defaultWorkOpen = isStreaming || hasAwaitingApproval || !finalTextItem
  const isWorkOpen = workExpanded ?? defaultWorkOpen
  const stepCount = (message.steps || []).length
  const fileSummary = summarizeFileChanges(message.steps)
  const workSummaryParts: string[] = []
  if (fileSummary.files.length > 0) {
    workSummaryParts.push(
      `${fileSummary.files.length} ${fileSummary.files.length === 1 ? 'file' : 'files'} (+${fileSummary.totalAddedLines} -${fileSummary.totalRemovedLines})`,
    )
  }
  if (stepCount > 0) workSummaryParts.push(`${stepCount} ${stepCount === 1 ? 'step' : 'steps'}`)
  else workSummaryParts.push('thought')
  const workTitle = isStreaming
    ? `Working · ${workSummaryParts.join(' · ')}`
    : `Worked for ${formatWorkedDuration(elapsedWorkMs)} · ${workSummaryParts.join(' · ')}`

  async function copyMessage() {
    await navigator.clipboard.writeText(message.content || message.thinking || '')
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1400)
  }

  function renderTimelineItem(item: ChatTimelineItem) {
    if (item.kind === 'thinking') {
      return <InlineThinkingBlock key={item.id} item={item} messageStreaming={isStreaming} />
    }
    if (item.kind === 'tool') {
      const step = stepsById.get(item.stepId)
      if (!step) return null
      return (
        <InlineToolStepCard
          key={item.id}
          step={step}
          messageStreaming={isStreaming}
          activeApproval={activeApproval}
          onRespondApproval={onRespondApproval}
          onOpenFile={(filePath, preferredMode) => onOpenReview(message.id, filePath, preferredMode)}
        />
      )
    }
    return (
      <div className="markdown-content" key={item.id}>
        <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={{ pre: MarkdownPre, img: MarkdownImage }}>
          {item.text}
        </ReactMarkdown>
      </div>
    )
  }

  return (
    <article className={`message-row ${user ? 'user-message-row' : 'assistant-message-row'}`}>
      {!user && <div className="assistant-avatar"><LumasMark/></div>}
      <div className={`message-content ${user ? 'user-message' : ''}`}>
        {user ? (
          <p>{message.content}</p>
        ) : (
          <div className="assistant-timeline">
            {workItems.length > 0 && (
              <div className={`work-group${isWorkOpen ? ' open' : ' collapsed'}`}>
                <button
                  type="button"
                  className="work-group-toggle"
                  aria-expanded={isWorkOpen}
                  onClick={() => setWorkExpanded(!isWorkOpen)}
                >
                  {isStreaming && <LoaderCircle size={12} className="spin" />}
                  <span>{workTitle}</span>
                  {isWorkOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
                {isWorkOpen && <div className="work-group-body">{workItems.map(renderTimelineItem)}</div>}
              </div>
            )}
            {trailingItems.map(renderTimelineItem)}
          </div>
        )}
        {message.attachments?.length ? <ChatAttachments files={message.attachments} status={message.status}/> : null}
        {!user && (fileSummary.files.length > 0 || fileSummary.foldersCreated.length > 0) && (
          <div className="files-changed-wrap">
            <div className="files-changed-card">
              <button
                type="button"
                className="files-changed-summary"
                aria-expanded={reviewOpen}
                title="Click to open changes in sidebar"
                onClick={() => onOpenReview(message.id)}
              >
                <span className="files-changed-count">
                  {fileSummary.files.length} {fileSummary.files.length === 1 ? 'file' : 'files'} changed
                </span>
                {fileSummary.foldersCreated.length > 0 && (
                  <span className="files-changed-folders">
                    · {fileSummary.foldersCreated.length} {fileSummary.foldersCreated.length === 1 ? 'folder' : 'folders'} created
                  </span>
                )}
                <span className="inline-diff-stats">
                  <span className="diff-add">+{fileSummary.totalAddedLines}</span>
                  <span className="diff-del">-{fileSummary.totalRemovedLines}</span>
                  {(fileSummary.totalAddedWords > 0 || fileSummary.totalRemovedWords > 0) && (
                    <span className="diff-words">
                      ({fileSummary.totalAddedWords ? `+${fileSummary.totalAddedWords}w` : '0w'}/{fileSummary.totalRemovedWords ? `-${fileSummary.totalRemovedWords}w` : '0w'})
                    </span>
                  )}
                </span>
              </button>
              <button
                type="button"
                className="files-changed-chevron-btn"
                title={reviewOpen ? 'Collapse file list' : 'Expand file list'}
                aria-label={reviewOpen ? 'Collapse file list' : 'Expand file list'}
                onClick={() => setReviewOpen(open => !open)}
              >
                <ChevronRight size={13} className={`files-changed-chevron${reviewOpen ? ' open' : ''}`} />
              </button>
              <button
                type="button"
                className="files-changed-review-btn"
                onClick={() => onOpenReview(message.id)}
              >
                <FileDiff size={13} />
                <span>Review</span>
              </button>
            </div>
            {reviewOpen && (
              <div className="files-changed-drawer">
                {fileSummary.foldersCreated.map(folder => (
                  <div className="files-changed-row folder-row" key={`folder:${folder}`}>
                    <span className="file-action-badge created"><FolderPlus size={11} />New folder</span>
                    <code className="files-changed-path">{folder}/</code>
                  </div>
                ))}
                {fileSummary.files.map(file => (
                  <button
                    type="button"
                    key={file.path}
                    className="files-changed-row"
                    title={`Open ${file.path} in Review sidebar`}
                    onClick={() => onOpenReview(message.id, file.path, 'diff')}
                  >
                    <span className={`file-action-badge ${file.action}`}>
                      {file.action === 'created' ? 'Created' : file.action === 'edited' ? 'Edited' : file.action === 'deleted' ? 'Deleted' : 'Moved'}
                    </span>
                    <code className="files-changed-path" title={file.path}>{file.path}</code>
                    <span className="inline-diff-stats">
                      <span className="diff-add">+{file.addedLines}</span>
                      <span className="diff-del">-{file.removedLines}</span>
                      {(file.addedWords > 0 || file.removedWords > 0) && (
                        <span className="diff-words">
                          +{file.addedWords}w -{file.removedWords}w
                        </span>
                      )}
                    </span>
                    <ChevronRight size={12} className="files-changed-chevron" />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {(() => {
          const runningBgSteps = !user ? (message.steps || []).filter(step => step.background) : []
          if (!runningBgSteps.length) return null
          return <BackgroundTasksCard steps={runningBgSteps} />
        })()}
        <div className="message-actions"><span>{formatTime(message.createdAt)}</span><button title="Copy message" onClick={() => void copyMessage()}>{copied ? <Check size={13} /> : <Copy size={13} />}</button>{isStreaming && <span className="streaming-mark" />}</div>
      </div>
      {user && <div className="user-avatar">{userInitial}</div>}
    </article>
  )
})

function BackgroundTasksCard({ steps }: { steps: ChatToolStep[] }) {
  const [expanded, setExpanded] = useState(false)
  const [stoppingPid, setStoppingPid] = useState<number | null>(null)
  const logRef = useRef<HTMLPreElement>(null)
  const combinedOutputs = steps.map(s => s.output || '').join('\n')

  useEffect(() => {
    if (expanded && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight
    }
  }, [expanded, combinedOutputs])

  async function handleStop(pid: number) {
    if (stoppingPid === pid) return
    setStoppingPid(pid)
    try {
      await window.lumas.stopBackgroundCommand(pid)
    } finally {
      setStoppingPid(current => (current === pid ? null : current))
    }
  }

  return (
    <div className={`bg-tasks-card${expanded ? ' expanded' : ''}`}>
      <div
        className="bg-tasks-indicator"
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        aria-label={`${steps.length} ${steps.length === 1 ? 'task' : 'tasks'} running — click to ${expanded ? 'collapse' : 'maximize and view logs'}`}
        title={expanded ? 'Click to minimize' : 'Click to maximize and view live logs'}
        onClick={() => setExpanded(v => !v)}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setExpanded(v => !v)
          }
        }}
      >
        <LoaderCircle size={12} className="spin" />
        <strong>{steps.length} {steps.length === 1 ? 'task' : 'tasks'} running</strong>
        {!expanded && (steps[0].command || steps[0].label) && (
          <span className="bg-tasks-cmd" title={steps[0].command || steps[0].label}>
            {steps[0].command || steps[0].label}
          </span>
        )}
        {steps.length === 1 && steps[0].pid && (
          <button
            type="button"
            className="bg-tasks-stop"
            title="Stop background process"
            disabled={stoppingPid === steps[0].pid}
            onClick={event => {
              event.stopPropagation()
              void handleStop(steps[0].pid!)
            }}
          >
            <Square size={9} fill="currentColor" />
            <span>{stoppingPid === steps[0].pid ? 'Stopping…' : 'Stop'}</span>
          </button>
        )}
        {expanded ? <ChevronDown size={13} className="bg-tasks-chevron" /> : <ChevronRight size={13} className="bg-tasks-chevron" />}
      </div>

      {expanded && (
        <div className="bg-tasks-body">
          {steps.map((step, index) => (
            <div className="bg-tasks-item" key={step.id}>
              <div className="bg-tasks-item-head">
                <div className="bg-tasks-item-meta">
                  {step.pid && <span className="inline-bg-pill">PID {step.pid}</span>}
                  {step.shell && <span className="bg-tasks-shell">{step.shell}</span>}
                  {step.cwd && <code className="bg-tasks-cwd" title={step.cwd}>{step.cwd}</code>}
                </div>
                {step.pid && steps.length > 1 && (
                  <button
                    type="button"
                    className="bg-tasks-stop"
                    title="Stop background process"
                    disabled={stoppingPid === step.pid}
                    onClick={() => void handleStop(step.pid!)}
                  >
                    <Square size={9} fill="currentColor" />
                    <span>{stoppingPid === step.pid ? 'Stopping…' : 'Stop'}</span>
                  </button>
                )}
              </div>
              {step.command && <pre className="bg-tasks-command">{step.command}</pre>}
              {step.urls && step.urls.length > 0 && (
                <div className="bg-tasks-urls">
                  {step.urls.map(url => (
                    <a key={url} href={url} target="_blank" rel="noreferrer">{url}</a>
                  ))}
                </div>
              )}
              <pre ref={index === 0 ? logRef : undefined} className="bg-tasks-logs">
                {step.output?.trim() ? step.output : 'Waiting for process logs…'}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function MarkdownPre({ children }: React.ComponentProps<'pre'>) {
  const codeText = React.Children.toArray(children).map(child => {
    if (typeof child === 'string') return child
    if (React.isValidElement<{ children?: React.ReactNode }>(child)) return child.props.children
    return ''
  }).join('')
  return <CodeBlock onCopy={() => navigator.clipboard.writeText(codeText)}>{children}</CodeBlock>
}

function CodeBlock({ children, onCopy }: { children: React.ReactNode; onCopy: () => Promise<void> }) {
  const [copied, setCopied] = useState(false)
  return <div className="code-block"><div className="code-header"><span><Code2 size={12} />CODE</span><button onClick={() => void onCopy().then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1400) })}>{copied ? <Check size={12} /> : <Copy size={12} />}{copied ? 'Copied' : 'Copy'}</button></div><pre>{children}</pre></div>
}

export default App
