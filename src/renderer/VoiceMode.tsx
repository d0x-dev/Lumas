import { useEffect, useRef, useState } from 'react'
import { AudioLines, ChevronDown, ChevronUp, Mic, MicOff, Settings2, Volume2, VolumeX, X } from 'lucide-react'
import type { VoiceAction, VoiceLine, VoiceReplyRequest } from '@shared/contracts'
import './voice-mode.css'

interface Props extends Pick<VoiceReplyRequest, 'providerId' | 'mode' | 'intelligence' | 'conversationId' | 'workspacePath' | 'expertId'> {
  onClose: () => void
  model: string
}
type PendingApproval = Extract<VoiceAction, { type: 'approval' }> & { busy?: boolean; error?: string }
const accessLabels = { chat: 'Chat', agent: 'Ask for approval', autonomous: 'Approve safe actions', full_access: 'Full access' }
const languages = { en: 'English', auto: 'Detect language', hi: 'Hindi', es: 'Spanish', fr: 'French', de: 'German', pt: 'Portuguese', ar: 'Arabic', ja: 'Japanese', zh: 'Chinese' }

export function VoiceMode({ onClose, providerId, model, mode, intelligence, conversationId, workspacePath, expertId }: Props) {
  const [micMuted, setMicMuted] = useState(false)
  const [speakerMuted, setSpeakerMuted] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const mute = useRef({ mic: false, speaker: false })
  const inputStream = useRef<MediaStream | undefined>(undefined)
  const outputGain = useRef<GainNode | undefined>(undefined)
  const settings = useRef<HTMLDivElement>(null)
  const language = useRef('en')
  const history = useRef<VoiceLine[]>([])
  const [lines, setLines] = useState<VoiceLine[]>([])
  const [status, setStatus] = useState('Opening microphone…')
  const [error, setError] = useState('')
  const [approvals, setApprovals] = useState<PendingApproval[]>([])
  const approval = approvals[0]
  const activeReply = useRef<string | undefined>(undefined)
  const preferences = useRef({ mode, intelligence, conversationId, workspacePath, expertId })
  preferences.current = { mode, intelligence, conversationId, workspacePath, expertId }
  const [retry, setRetry] = useState(0)
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => { if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight }, [lines, collapsed])
  useEffect(() => {
    const started = Date.now()
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!settingsOpen) return
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !settings.current?.contains(event.target)) setSettingsOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [settingsOpen])

  useEffect(() => {
    let live = true
    let epoch = 0
    let microphone: MediaStream | undefined
    let context: AudioContext | undefined
    let player: AudioBufferSourceNode | undefined
    let capture: AudioWorkletNode | undefined
    let transcription = Promise.resolve()
    const followups: string[] = []
    let listening = false
    let deltaHandler: ((id: string, text: string) => void) | undefined
    const unsubscribe = window.lumas.onVoiceDelta((id, text) => deltaHandler?.(id, text))
    const unsubscribeAction = window.lumas.onVoiceAction((id, action) => {
      if (!live) return
      if (action.type === 'followup') {
        if (action.text.trim()) followups.push(action.text)
        if (listening) listen()
        return
      }
      if (action.type === 'approval_closed') {
        setApprovals(items => items.filter(item => item.requestId !== action.requestId))
        return
      }
      if (action.type === 'approval') {
        if (action.background || activeReply.current === id) {
          setApprovals(items => items.some(item => item.requestId === action.requestId) ? items : [...items, action])
        }
      } else if (activeReply.current === id) {
        setStatus(action.label)
      }
    })
    const current = (turn: number) => live && turn === epoch
    const refresh = () => setLines(history.current.map(line => ({ ...line })))
    function fail(reason: unknown) {
      if (live) { setError(reason instanceof Error ? reason.message : String(reason)); setStatus('Voice needs attention') }
    }

    function createPlayback(turn: number) {
      const answer: VoiceLine = { role: 'assistant', content: '' }
      let pending = ''
      let playback = Promise.resolve()
      async function say(sentence: string) {
        if (!current(turn) || !context) return
        const clip = await window.lumas.voiceAudio(sentence)
        if (!current(turn)) return
        const bytes = Uint8Array.from(atob(clip.audio), c => c.charCodeAt(0))
        const buffer = await context.decodeAudioData(bytes.buffer)
        if (!current(turn)) return
        const source = context.createBufferSource()
        source.buffer = buffer
        source.connect(outputGain.current!)
        player = source
        const start = context.currentTime
        const prefix = answer.content ? answer.content + ' ' : ''
        if (!answer.content) history.current.push(answer)
        let mark = 0
        const clock = context
        const caption = () => {
          const elapsed = (clock.currentTime - start) * 1000
          let end = 0
          while (mark < clip.marks.length && clip.marks[mark].ms <= elapsed) end = clip.marks[mark++].end
          if (end && current(turn)) { answer.content = prefix + sentence.slice(0, end); refresh() }
        }
        await new Promise<void>(resolve => {
          const timer = window.setInterval(caption, 25)
          source.onended = () => {
            clearInterval(timer)
            source.disconnect()
            if (player === source) player = undefined
            if (current(turn)) { answer.content = prefix + sentence; refresh() }
            resolve()
          }
          setStatus('Speaking · microphone on')
          source.start()
        })
      }
      function write(text: string, final = false) {
        pending += text
        while (pending.trim()) {
          const split = /[.!?。！？।](?:\s+|$)|\n/.exec(pending)
          let end = split ? split.index + split[0].length : final ? pending.length : 0
          if (pending.length > 350 && (!end || end > 350)) end = pending.lastIndexOf(' ', 350) + 1 || 350
          if (!end) break
          const sentence = pending.slice(0, end).trim()
          pending = pending.slice(end)
          if (sentence) playback = playback.then(() => say(sentence))
          // A synthesis failure can arrive before the provider finishes streaming.
          void playback.catch(() => {})
        }
        return playback
      }
      return write
    }

    function listen() {
      if (!live) return
      const next = followups.shift()
      listening = !next
      if (!next) {
        setStatus('Listening')
        return
      }
      const turn = ++epoch
      setStatus('Background task update')
      const speak = createPlayback(turn)
      void speak(next, true).then(() => {
        if (current(turn)) listen()
      }).catch(reason => { if (current(turn)) fail(reason) })
    }

    async function respond(turn: number) {
      const id = crypto.randomUUID()
      activeReply.current = id
      const input = history.current.filter(line => line.content).slice(-64).map(line => ({...line, content: line.content.slice(-8000)}))
      const speak = createPlayback(turn)
      let streamText = ''
      deltaHandler = (token, delta) => {
        if (token === id && current(turn)) {
          streamText += delta
          void speak(delta)
        }
      }
      setStatus('Thinking · microphone on')
      try {
        const full = await window.lumas.voiceReply({ id, providerId, modelId: model, lines: input, ...preferences.current })
        if (!current(turn)) return
        await speak(full.startsWith(streamText) ? full.slice(streamText.length) : '', true)
        if (current(turn)) listen()
      } catch (reason) {
        if (current(turn)) { ++epoch; player?.stop(); fail(reason) }
      } finally {
        if (activeReply.current === id) {
          activeReply.current = undefined
          setApprovals(items => items.filter(item => item.background))
        }
      }
    }

    async function open() {
      setError('')
      setApprovals([])
      setStatus('Opening microphone…')
      if (!model || !providerId) throw new Error('Choose a model before opening voice.')
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })
      if (!live) { stream.getTracks().forEach(track => track.stop()); return }
      microphone = stream
      inputStream.current = stream
      stream.getAudioTracks().forEach(track => { track.enabled = !mute.current.mic })
      context = new AudioContext({ sampleRate: 16000 })
      outputGain.current = context.createGain()
      outputGain.current.gain.value = mute.current.speaker ? 0 : 1
      outputGain.current.connect(context.destination)
      await context.audioWorklet.addModule('./voice-capture.js')
      if (!live) return
      capture = new AudioWorkletNode(context, 'voice-capture')
      context.createMediaStreamSource(stream).connect(capture)
      capture.connect(context.destination) // Worklet's output is silent.
      capture.port.onmessage = ({ data }) => {
        if (!live) return
        if (mute.current.mic) {
          if (data !== 'start' && !listening && !activeReply.current) listen()
          return
        }
        if (data === 'start') {
          epoch++
          listening = false
          activeReply.current = undefined
          setApprovals(items => items.filter(item => item.background))
          player?.stop()
          void window.lumas.voiceInterrupt().catch(fail)
          setError('')
          setStatus('Hearing you…')
          return
        }
        const turn = epoch
        const lang = language.current
        setStatus('Transcribing · microphone on')
        transcription = transcription.then(async () => {
          if (!live) return
          const text = (await window.lumas.voiceTranscribe(new Uint8Array(data), lang)).trim()
          if (!live) return
          if (text) { history.current.push({ role: 'user', content: text }); refresh() }
          if (current(turn)) {
            if (text) void respond(turn)
            else listen()
          }
        }).catch(fail)
      }
      await context.resume()
      if (epoch === 0) listen()
    }
    void open().catch(fail)
    return () => {
      live = false
      activeReply.current = undefined
      unsubscribe()
      unsubscribeAction()
      player?.stop()
      capture?.disconnect()
      microphone?.getTracks().forEach(track => track.stop())
      inputStream.current = undefined
      outputGain.current = undefined
      if (context) void context.close()
      void window.lumas.voiceStop().catch(() => {})
    }
  }, [model, providerId, retry])

  async function decide(pending: PendingApproval, approved: boolean) {
    if (pending.busy) return
    setApprovals(items => items.map(item => item.requestId === pending.requestId ? { ...item, busy: true, error: undefined } : item))
    try {
      await window.lumas.voiceApprove(pending.requestId, approved)
      setApprovals(items => items.filter(item => item.requestId !== pending.requestId))
    } catch (reason) {
      const error = reason instanceof Error ? reason.message : String(reason)
      setApprovals(items => items.map(item => item.requestId === pending.requestId ? { ...item, busy: false, error } : item))
    }
  }

  function toggleMic() {
    mute.current.mic = !mute.current.mic
    inputStream.current?.getAudioTracks().forEach(track => { track.enabled = !mute.current.mic })
    setMicMuted(mute.current.mic)
  }
  function toggleSpeaker() {
    mute.current.speaker = !mute.current.speaker
    if (outputGain.current) outputGain.current.gain.value = mute.current.speaker ? 0 : 1
    setSpeakerMuted(mute.current.speaker)
  }
  const phase = approval ? 'Waiting for approval' : micMuted && (status === 'Listening' || status === 'Hearing you…') ? 'Microphone muted' : micMuted ? status.replace(' · microphone on', '') : status
  return <section className="voice-panel" aria-label="Voice call">
    <header className="voice-toolbar">
      <div className="voice-heading"><AudioLines size={15} aria-hidden="true"/><strong>Lumas</strong>
        <time className="voice-duration" aria-label="Call duration">{String(Math.floor(elapsed / 60)).padStart(2, '0')}:{String(elapsed % 60).padStart(2, '0')}</time>
      </div>
      <div className="voice-status"><strong role="status" title={phase}>{phase}</strong></div>
      <div className="voice-controls">
        <button type="button" aria-label={micMuted ? 'Unmute microphone' : 'Mute microphone'} title={micMuted ? 'Unmute microphone' : 'Mute microphone'} aria-pressed={micMuted} onClick={toggleMic}>
          {micMuted ? <MicOff/> : <Mic/>}</button>
        <button type="button" aria-label={speakerMuted ? 'Unmute speaker' : 'Mute speaker'} title={speakerMuted ? 'Unmute speaker' : 'Mute speaker'} aria-pressed={speakerMuted} onClick={toggleSpeaker}>
          {speakerMuted ? <VolumeX/> : <Volume2/>}</button>
        <div className="voice-settings" ref={settings} onKeyDown={event => {
          if (settingsOpen && event.key === 'Escape') { event.stopPropagation(); setSettingsOpen(false); settings.current?.querySelector('button')?.focus() }
        }}>
          <button type="button" aria-label="Voice settings" title="Voice settings" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(v => !v)}><Settings2/><ChevronDown size={12}/></button>
          {settingsOpen && <div className="voice-settings-menu">
            <label>Spoken language <select defaultValue={language.current} onChange={e => { language.current = e.target.value }}>
              {Object.entries(languages).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select></label>
            <small>{accessLabels[mode]} · {model}</small>
          </div>}
        </div>
        <button type="button" className="voice-collapse" aria-expanded={!collapsed} aria-label={collapsed ? 'Expand voice captions' : 'Collapse voice captions'} title={collapsed ? 'Expand captions' : 'Collapse captions'} onClick={() => setCollapsed(v => !v)}>
          {collapsed ? <ChevronUp/> : <ChevronDown/>}</button>
        <button type="button" className="voice-end" aria-label="End voice call" onClick={onClose}><X/>End</button>
      </div>
    </header>
    {approval && <section className="voice-approval" aria-label="Review action">
      <strong>{approval.background ? 'Review background action' : 'Review action'}</strong>
      <small>{approval.shell} · {approval.cwd}</small>
      <pre>{approval.command}</pre>
      {approval.error && <p role="alert">{approval.error}</p>}
      <div><button aria-label="Reject action" disabled={approval.busy} onClick={() => void decide(approval, false)}>Reject</button>
        <button aria-label="Approve action" disabled={approval.busy} className="voice-primary" onClick={() => void decide(approval, true)}>Approve</button></div>
    </section>}
    {!collapsed && <div ref={scroll} className="voice-captions" aria-label="Call transcript">{lines.filter(line => line.content).map((line, i) =>
      <section key={i}><strong>{line.role === 'user' ? 'You' : 'Lumas'}</strong><p>{line.content}</p></section>)}</div>
    }
    {error && <div className="voice-warning" role="alert">{error}<button onClick={() => setRetry(n => n + 1)}>Reconnect</button></div>}
  </section>
}
