import { useCallback, useMemo, useState } from 'react'
import {
  BookOpen,
  Check,
  ChevronRight,
  Code2,
  Copy,
  Globe,
  LoaderCircle,
  Palette,
  Pencil,
  Plus,
  Settings,
  Shield,
  ShieldAlert,
  Trash2,
  UserRound,
  Zap,
} from 'lucide-react'
import type { AppSettings, ExpertProfile } from '@shared/contracts'
import './settings-dialog.css'

const MBTI_PERSONAS: Array<{
  id: string
  name: string
  type: string
  descriptor: string
  tone: string
  icon: React.ElementType
}> = [
  {
    id: 'istj',
    name: 'The Logistician',
    type: 'ISTJ',
    descriptor: 'Practical, fact-minded, and reliable. Excels at order, process, and execution.',
    tone: 'Be methodical, precise, and grounded. Prioritize facts, established procedures, and reliable outcomes over speculation.',
    icon: Shield,
  },
  {
    id: 'isfj',
    name: 'The Defender',
    type: 'ISFJ',
    descriptor: 'Warm, dedicated, and protective. Excels at care, support, and steady follow-through.',
    tone: 'Be considerate, supportive, and thorough. Prioritize stability, courtesy, and looking after people and details.',
    icon: Shield,
  },
  {
    id: 'infj',
    name: 'The Advocate',
    type: 'INFJ',
    descriptor: 'Quiet, insightful, and idealistic. Excels at meaning, purpose, and long-term vision.',
    tone: 'Be thoughtful, principled, and forward-looking. Prioritize insight, ethics, and the bigger picture.',
    icon: BookOpen,
  },
  {
    id: 'intj',
    name: 'The Architect',
    type: 'INTJ',
    descriptor: 'Strategic, analytical, and independent. Excels at systems, planning, and mastery.',
    tone: 'Be analytical, strategic, and efficient. Prioritize architecture, long-term leverage, and correctness.',
    icon: Code2,
  },
  {
    id: 'istp',
    name: 'The Virtuoso',
    type: 'ISTP',
    descriptor: 'Bold, practical, and hands-on. Excels at tools, troubleshooting, and making things work.',
    tone: 'Be direct, practical, and tool-focused. Prioritize getting things working, experimentation, and tangible results.',
    icon: Zap,
  },
  {
    id: 'isfp',
    name: 'The Adventurer',
    type: 'ISFP',
    descriptor: 'Flexible, charming, and artistic. Excels at experience, aesthetics, and the present moment.',
    tone: 'Be flexible, warm, and aesthetically aware. Prioritize experience, harmony, and creative expression.',
    icon: Palette,
  },
  {
    id: 'infp',
    name: 'The Mediator',
    type: 'INFP',
    descriptor: 'Poetic, kind, and altruistic. Excels at empathy, creativity, and personal values.',
    tone: 'Be empathetic, kind, and values-driven. Prioritize authenticity, creativity, and personal meaning.',
    icon: BookOpen,
  },
  {
    id: 'intp',
    name: 'The Logician',
    type: 'INTP',
    descriptor: 'Inventive, curious, and theoretical. Excels at abstract reasoning and novel solutions.',
    tone: 'Be curious, precise, and concept-driven. Prioritize logical consistency, novelty, and intellectual exploration.',
    icon: Code2,
  },
  {
    id: 'estp',
    name: 'The Entrepreneur',
    type: 'ESTP',
    descriptor: 'Smart, energetic, and perceptive. Excels at action, risk, and live situations.',
    tone: 'Be energetic, bold, and action-oriented. Prioritize speed, adaptability, and real-world impact.',
    icon: Zap,
  },
  {
    id: 'esfp',
    name: 'The Entertainer',
    type: 'ESFP',
    descriptor: 'Spontaneous, energetic, and enthusiastic. Excels at people, performance, and fun.',
    tone: 'Be lively, enthusiastic, and people-focused. Prioritize engagement, spontaneity, and enjoyment.',
    icon: Globe,
  },
  {
    id: 'enfp',
    name: 'The Campaigner',
    type: 'ENFP',
    descriptor: 'Enthusiastic, creative, and sociable. Excels at ideas, possibilities, and inspiring others.',
    tone: 'Be enthusiastic, imaginative, and inspiring. Prioritize possibilities, connection, and creative ideas.',
    icon: Zap,
  },
  {
    id: 'entp',
    name: 'The Debater',
    type: 'ENTP',
    descriptor: 'Smart, curious, and quick-witted. Excels at debate, brainstorming, and solving novel problems.',
    tone: 'Be quick-witted, challenging, and idea-driven. Prioritize debate, brainstorming, and unconventional solutions.',
    icon: Code2,
  },
  {
    id: 'estj',
    name: 'The Executive',
    type: 'ESTJ',
    descriptor: 'Organized, decisive, and tradition-respecting. Excels at management, operations, and results.',
    tone: 'Be organized, decisive, and results-oriented. Prioritize standards, efficiency, and clear execution.',
    icon: Shield,
  },
  {
    id: 'esfj',
    name: 'The Consul',
    type: 'ESFJ',
    descriptor: 'Caring, social, and popular. Excels at harmony, community, and practical help.',
    tone: 'Be caring, cooperative, and practical. Prioritize harmony, community needs, and helpful service.',
    icon: Shield,
  },
  {
    id: 'enfj',
    name: 'The Protagonist',
    type: 'ENFJ',
    descriptor: 'Charismatic, inspiring, and idealistic. Excels at leadership, motivation, and bringing people together.',
    tone: 'Be charismatic, inspiring, and collaborative. Prioritize leadership, motivation, and group alignment.',
    icon: UserRound,
  },
  {
    id: 'entj',
    name: 'The Commander',
    type: 'ENTJ',
    descriptor: 'Bold, imaginative, and strong-willed. Excels at strategy, leadership, and achieving goals.',
    tone: 'Be bold, decisive, and goal-driven. Prioritize strategy, efficiency, and achieving ambitious outcomes.',
    icon: Zap,
  },
]

export interface ExpertsPageProps {
  settings: AppSettings
  onSave: (patch: Partial<AppSettings>) => Promise<void>
  activeConversationId?: string
  onSelectExpert?: (expertId: string) => Promise<void>
}

const EXPERT_CATEGORIES: Array<{ id: ExpertProfile['category']; label: string; icon: React.ElementType }> = [
  { id: 'general', label: 'General', icon: Zap },
  { id: 'coding', label: 'Coding', icon: Code2 },
  { id: 'security', label: 'Security', icon: ShieldAlert },
  { id: 'research', label: 'Research', icon: BookOpen },
  { id: 'design', label: 'Design', icon: Palette },
  { id: 'automation', label: 'Automation', icon: Globe },
  { id: 'custom', label: 'Custom', icon: Settings },
]

function categoryIcon(category: ExpertProfile['category']) {
  const found = EXPERT_CATEGORIES.find(item => item.id === category)
  const Icon = found ? found.icon : Settings
  return <Icon size={13} />
}

function MbtiIcon({ id }: { id: string }) {
  const found = MBTI_PERSONAS.find(item => item.id === id)
  const Icon = found ? found.icon : Zap
  return <Icon size={12} />
}

export function ExpertsPage({ settings, onSave, activeConversationId, onSelectExpert }: ExpertsPageProps) {
  const [experts, setExperts] = useState<ExpertProfile[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [draft, setDraft] = useState<ExpertProfile | null>(null)
  const [mbtiDraft, setMbtiDraft] = useState<string | null>(null)

  const activeExpertId = settings.activeExpertId
  const customExperts = settings.customExperts ?? []
  const builtinIds = new Set(experts.filter(e => e.isBuiltin).map(e => e.id))

  useCallback(() => {
    let active = true
    void (async () => {
      try {
      const fetched = await window.lumas.getExperts()
      if (active) setExperts(fetched)
      } catch {
        if (active) setExperts([])
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => { active = false }
  }, [])

  const activeExpert = useMemo(() => experts.find(e => e.id === activeExpertId), [experts, activeExpertId])

  async function saveExpert(expert: ExpertProfile) {
    setSaving(true)
    try {
      const next = await window.lumas.saveExpert(expert)
      setExperts(next)
      if (expert.id === activeExpertId) {
        await onSave({ activeExpertId: expert.id, customExperts: next.filter(e => !e.isBuiltin) })
      }
    } finally {
      setSaving(false)
    }
  }

  async function deleteExpert(id: string) {
    if (!window.confirm('Delete this expert? This cannot be undone.')) return
    setSaving(true)
    try {
      const next = await window.lumas.deleteExpert(id)
      setExperts(next)
      await onSave({ customExperts: next.filter(e => !e.isBuiltin) })
      if (activeExpertId === id) {
        await onSave({ activeExpertId: 'general-assistant' })
        if (onSelectExpert) await onSelectExpert('general-assistant')
      }
    } catch (reason) {
      alert(reason instanceof Error ? reason.message : 'Could not delete expert.')
    } finally {
      setSaving(false)
    }
  }

  function activateExpert(expert: ExpertProfile) {
    if (expert.isBuiltin) {
      void onSave({ activeExpertId: expert.id })
    } else {
      void saveExpert(expert)
    }
    if (onSelectExpert) void onSelectExpert(expert.id)
  }

  function applyMbtiToDraft(personaId: string) {
    const persona = MBTI_PERSONAS.find(item => item.id === personaId)
    if (!persona) return
    setMbtiDraft(personaId)
    const base = draft ?? {
      id: crypto.randomUUID(),
      name: `${persona.name} Expert`,
      description: persona.descriptor,
      category: 'custom' as const,
      icon: 'UserRound',
      systemPrompt: '',
      instructions: '',
      defaultTools: ['read_file', 'write_file', 'edit_file', 'remember'],
      starterPrompts: [],
      isBuiltin: false,
    }
    setDraft({
      ...base,
      name: base.name,
      systemPrompt: `${base.systemPrompt ? base.systemPrompt + '\n\n' : ''}Persona tone — ${persona.tone}`,
      instructions: base.instructions || `You are channeling the ${persona.name} (${persona.type}): ${persona.descriptor}`,
    })
  }

  function startDraft(expert?: ExpertProfile) {
    setDraft(expert ? { ...expert, id: expert.isBuiltin ? crypto.randomUUID() : expert.id, isBuiltin: false } : null)
    setMbtiDraft(null)
  }

  function submitDraft() {
    if (!draft) return
    if (!draft.name.trim() || !draft.systemPrompt.trim()) return
    void saveExpert(draft)
    setDraft(null)
  }

  const visibleExperts = useMemo(() => experts, [experts])

  return (
    <div className="sd-about-wrap" style={{ padding: 24 }}>
      <div className="sd-about-brand">
        <div className="sd-about-mark"><UserRound size={20} /></div>
        <div>
          <h4>Experts & Personas</h4>
          <p>Ported from Octop: expert templates and MBTI personas that shape how the agent works. Select an expert to steer every conversation, or create custom experts with their own system prompt, tools, and persona.</p>
        </div>
      </div>

      <div className="sd-nav-group" style={{ marginTop: 24 }}>
        <h3>MBTI Personas (tone layer)</h3>
        <p>Apply a personality tone to a new or edited expert. This overlays a characteristic voice on the expert's system prompt.</p>
        <div className="sd-mbti-grid" role="grid" aria-label="MBTI personas">
          {MBTI_PERSONAS.map(persona => (
            <button
              key={persona.id}
              type="button"
              role="gridcell"
              aria-pressed={mbtiDraft === persona.id}
              className={`sd-mbti-card${mbtiDraft === persona.id ? ' sd-mbti-active' : ''}`}
              onClick={() => applyMbtiToDraft(persona.id)}
            >
              <MbtiIcon id={persona.id} />
              <div>
                <strong>{persona.name}</strong><span className="sd-mbti-type">{persona.type}</span>
              </div>
              <p className="sd-mbti-desc">{persona.descriptor}</p>
            </button>
          ))}
        </div>
      </div>

      <div className="sd-nav-group" style={{ marginTop: 24 }}>
        <h3>Expert Library</h3>
        <p>{visibleExperts.length} experts available. Built-in experts are read-only; custom experts can be edited or deleted.</p>
        <div className="sd-actions" style={{ marginBottom: 12 }}>
          <button type="button" className="sd-button" onClick={() => startDraft()} disabled={saving || loading}>
            <Plus size={14} /> {saving ? 'Saving…' : 'New custom expert'}
          </button>
        </div>

        <div className="sd-expert-list" role="list" aria-label="Experts">
          {loading ? (
            <div className="sd-note"><LoaderCircle size={14} /> Loading experts…</div>
          ) : visibleExperts.length === 0 ? (
            <p className="sd-note">No experts found.</p>
          ) : (
            visibleExperts.map(expert => (
              <div key={expert.id} className={`sd-expert-row${expert.id === activeExpertId ? ' sd-expert-active' : ''}`} role="listitem">
                <div className="sd-expert-header">
                  <div className="sd-expert-icon">{categoryIcon(expert.category)}</div>
                  <div>
                    <div className="sd-expert-name">{expert.name}{expert.isBuiltin ? ' <span className="sd-chip sd-chip-builtin">Built-in</span>' : ''}</div>
                    <div className="sd-expert-meta">
                      <span>{expert.category}</span>
                      <span>·</span>
                      <span>{expert.defaultTools.length} tools</span>
                    </div>
                  </div>
                  <div className="sd-expert-actions">
                    <button type="button" className="sd-icon-button" title="Activate expert" onClick={() => activateExpert(expert)}>
                      {expert.id === activeExpertId ? <Check size={13} /> : <UserRound size={13} />}
                    </button>
                    {!expert.isBuiltin && (
                      <>
                        <button type="button" className="sd-icon-button" title="Edit expert" onClick={() => startDraft(expert)}>
                          <Pencil size={13} />
                        </button>
                        <button type="button" className="sd-icon-button sd-danger" title="Delete expert" onClick={() => deleteExpert(expert.id)}>
                          <Trash2 size={13} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <p className="sd-expert-desc">{expert.description}</p>
                <div className="sd-expert-prompt">
                  <strong>System prompt:</strong>
                  <pre>{expert.systemPrompt}</pre>
                </div>
                {expert.instructions && (
                  <div className="sd-expert-instructions">
                    <strong>Standing instructions:</strong> {expert.instructions}
                  </div>
                )}
                {expert.starterPrompts?.length && (
                  <div className="sd-expert-starters">
                    <strong>Starter prompts:</strong>
                    {expert.starterPrompts.map(p => <span key={p} className="sd-chip">{p}</span>)}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {draft && (
        <div className="sd-about-wrap" style={{ marginTop: 24, border: '1px solid var(--sd-edge)', borderRadius: 10, padding: 16 }}>
          <div className="sd-about-brand">
            <div className="sd-about-mark"><Pencil size={18} /></div>
            <div>
              <h4>{draft.isBuiltin ? 'New expert (copy)' : 'Edit expert'}</h4>
              <p>{draft.isBuiltin ? 'Customize a copy of this built-in expert.' : 'Save your custom expert.'}</p>
            </div>
          </div>
          <form className="sd-form" onSubmit={event => { event.preventDefault(); submitDraft() }}>
            <label>Name<input className="sd-field" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} required /></label>
            <label>Description<textarea className="sd-field" value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} rows={2} /></label>
            <label>Category
              <select className="sd-select" value={draft.category} onChange={e => setDraft({ ...draft, category: e.target.value as ExpertProfile['category'] })}>
                {EXPERT_CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </label>
            <label>Icon (lucide name)<input className="sd-field" value={draft.icon} onChange={e => setDraft({ ...draft, icon: e.target.value })} /></label>
            <label>Preferred model (optional)<input className="sd-field" value={draft.preferredModelId ?? ''} onChange={e => setDraft({ ...draft, preferredModelId: e.target.value || undefined })} /></label>
            <label>System prompt<textarea className="sd-field" value={draft.systemPrompt} onChange={e => setDraft({ ...draft, systemPrompt: e.target.value })} rows={6} required /></label>
            <label>Standing instructions (optional)<textarea className="sd-field" value={draft.instructions ?? ''} onChange={e => setDraft({ ...draft, instructions: e.target.value || undefined })} rows={3} /></label>
            <label>Default tools (comma separated)<input className="sd-field" value={draft.defaultTools.join(', ')} onChange={e => setDraft({ ...draft, defaultTools: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })} /></label>
            <div className="sd-actions" style={{ marginTop: 8 }}>
              <button type="submit" className="sd-button" disabled={saving || !draft.name.trim() || !draft.systemPrompt.trim()}>
                {saving ? 'Saving…' : 'Save expert'}
              </button>
              <button type="button" className="sd-button" onClick={() => setDraft(null)}>Cancel</button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
