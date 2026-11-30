import { randomUUID } from 'node:crypto'
import type { ChatEvent, VoiceAction, VoiceReplyRequest, VoiceTimelineEvent } from '../../src/shared/contracts'
import { LumasDatabase } from './db'
import type { AgentOrchestrator } from './orchestrator'

interface VoiceTurn {
  id: string
  finalText: string
  error?: string
  returned: boolean
  followupText: string
}

/** Owns the temporary messages, images and approvals for one open call. */
export class VoiceAgent {
  private readonly store = new LumasDatabase(':memory:')
  private readonly agent: AgentOrchestrator
  private readonly turns = new Map<string, VoiceTurn>()
  private foreground?: string
  private ended = false
  private closed = false
  private readonly approvals = new Map<string, string>()

  constructor(agent: AgentOrchestrator, private readonly delta: (id: string, text: string) => void,
    private readonly action: (id: string, action: VoiceAction) => void,
    private readonly timeline: (event: VoiceTimelineEvent) => void) {
    this.agent = agent.forVoice(this.store, event => this.onEvent(event))
  }

  private onEvent(event: ChatEvent) {
    if (this.ended) {
      if (event.type === 'done') this.closeWhenIdle()
      return
    }
    const key = event.type === 'message' ? event.message.conversationId : 'conversationId' in event ? event.conversationId : undefined
    const turn = key && this.turns.get(key)
    if (!turn || !key) return
    if (event.type === 'message' && event.message.role === 'assistant') {
      // The call owns its transcript and attachments. Mirror only assistant text and tool work.
      const { id, conversationId, content, steps, status, createdAt, timeline } = event.message
      this.timeline({ type: 'message', message: { id, conversationId, role: 'assistant', content, steps,
        status, createdAt, timeline: timeline?.filter(item => item.kind !== 'thinking') } })
    } else if (event.type === 'delta' || event.type === 'tool_step' || event.type === 'terminal' || event.type === 'done') {
      this.timeline(event)
    }
    switch (event.type) {
      case 'delta':
        if (turn.returned) turn.followupText += event.delta
        else if (this.foreground === key) this.delta(turn.id, event.delta)
        break
      case 'message':
        if (event.message.role === 'assistant' && event.message.status !== 'streaming') {
          if (event.message.status === 'error') turn.error = event.message.content
          turn.finalText = event.message.content
        }
        break
      case 'approval':
        if (!turn.returned && this.foreground !== key) this.agent.respondToApproval(event.requestId, false)
        else {
          if (event.stepId) this.approvals.set(event.stepId, event.requestId)
          this.action(turn.id, { type: 'approval', background: turn.returned, requestId: event.requestId, command: event.command, cwd: event.cwd, shell: event.shell })
        }
        break
      case 'tool_step': {
        const requestId = this.approvals.get(event.step.id)
        if (requestId && event.step.status !== 'awaiting_approval') {
          this.approvals.delete(event.step.id)
          this.action(turn.id, { type: 'approval_closed', requestId })
        }
        if (event.step.status === 'running' && this.foreground === key) this.action(turn.id, { type: 'status', label: event.step.label })
        break
      }
      case 'error':
        turn.error = event.message
        break
      case 'done':
        if (turn.returned) {
          const text = turn.followupText.trim() || turn.error
          if (text) this.action(turn.id, { type: 'followup', text })
          turn.followupText = ''
          queueMicrotask(() => this.releaseIdleTurn(key))
        }
        break
    }
  }

  private releaseIdleTurn(key: string) {
    if (this.ended) return
    if (!this.agent.isRunning(key) && !this.agent.getLiveBackgroundSteps(key).length) {
      this.agent.forgetConversation(key)
      this.turns.delete(key)
      this.store.deleteConversation(key)
    }
  }

  async reply(input: VoiceReplyRequest, workspacePath?: string) {
    const latest = input.lines.at(-1)
    if (latest?.role !== 'user') throw new Error('A voice reply requires a spoken request.')
    this.interrupt()
    const key = this.store.createConversation({ title: 'Voice call', workspacePath }).id
    const turn: VoiceTurn = { id: input.id, finalText: '', returned: false, followupText: '' }
    this.turns.set(key, turn)
    this.foreground = key
    try {
      const effectiveMode = input.mode === 'chat' ? 'full_access' : input.mode
      this.store.saveConversationSettings(key, { ...input, mode: effectiveMode })
      // Only words heard before a barge-in belong in the next request.
      const start = Date.now() - input.lines.length
      for (const [i, line] of input.lines.slice(0, -1).entries()) {
        this.store.saveMessage({ ...line, id: randomUUID(), conversationId: key, createdAt: new Date(start + i).toISOString(), status: 'complete' })
      }
      await this.agent.runMessage({ conversationId: key, providerId: input.providerId, modelId: input.modelId,
        mode: effectiveMode, intelligence: input.intelligence, content: latest.content, attachments: [] })
      if (turn.error) throw new Error(turn.error)
      return turn.finalText
    } finally {
      turn.returned = true
      this.releaseIdleTurn(key)
    }
  }

  approve(id: string, approved: boolean) { this.agent.respondToApproval(id, approved) }

  stopBackgroundCommand(pid: number) {
    return this.agent.stopBackgroundCommand(pid)
  }

  interrupt() {
    if (this.foreground && this.agent.isRunning(this.foreground)) this.agent.cancelGeneration(this.foreground)
    this.foreground = undefined
  }

  stop() {
    this.ended = true
    this.agent.endVoiceSession()
    for (const key of this.turns.keys()) this.agent.forgetConversation(key)
    this.closeWhenIdle()
  }

  private closeWhenIdle() {
    if (this.closed || [...this.turns.keys()].some(key => this.agent.isRunning(key))) return
    this.closed = true
    this.store.close()
    this.turns.clear()
    this.approvals.clear()
  }
}
