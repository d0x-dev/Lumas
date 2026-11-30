import { useEffect, useRef } from 'react'
import {
  BookOpen, Bug, Eye, FileCode2, Globe, Image as ImageIcon, ListChecks, MessageCircleQuestion,
  Mic, Minimize2, Mouse, PlusSquare, SearchCheck, ShieldAlert, Target, Workflow, Zap,
} from 'lucide-react'
import type { AppSettings, ChatMode, IntelligenceLevel } from '@shared/contracts'
import './slash-commands.css'

export interface SlashCommandItem {
  id: string
  command: string
  description: string
  kind: 'builtin' | 'skill' | 'workflow'
  instant?: 'new' | 'skills' | 'control' | 'voice'
  modeOverride?: ChatMode
  intelligenceOverride?: IntelligenceLevel
  promptPrefix?: string
  defaultPrompt?: string
}

export const BUILTIN_SLASH_COMMANDS: SlashCommandItem[] = [
  {
    id: 'goal',
    command: 'goal',
    description: 'Run thoroughly until the specified goal is completely finished and verified.',
    kind: 'builtin',
    promptPrefix: 'Goal mode — do not stop early. Complete the full task cleanly and verify every result:\n',
  },
  {
    id: 'plan',
    command: 'plan',
    description: 'Inspect relevant code/files first and create a clear step-by-step plan before making edits.',
    kind: 'builtin',
    promptPrefix: 'Plan first: inspect relevant files, outline a clear step-by-step plan, then execute cleanly:\n',
  },
  {
    id: 'grill-me',
    command: 'grill-me',
    description: 'Interview me with sharp clarifying questions to resolve edge cases before acting.',
    kind: 'builtin',
    modeOverride: 'chat',
    promptPrefix: 'Before writing code or changing anything, ask concise numbered questions to clarify edge cases and requirements for:\n',
  },
  {
    id: 'browser',
    command: 'browser',
    description: 'Open & control sites visually in Lumas Agent Browser with live arrow & screenshots.',
    kind: 'builtin',
    promptPrefix: 'Use the built-in Lumas Agent Browser (`browser_navigate`, `browser_inspect`, `browser_control`, `browser_screenshot`) to visually inspect and complete this web task:\n',
  },
  {
    id: 'boost',
    command: 'boost',
    description: 'Switch to Ultra intelligence for complex multi-file coding, debugging, and deep verification.',
    kind: 'builtin',
    intelligenceOverride: 'ultra',
    promptPrefix: 'Deep analysis mode (Ultra): investigate thoroughly from multiple angles and rigorously verify:\n',
  },
  {
    id: 'full',
    command: 'full',
    description: 'Switch to Full access mode (runs every command and tool immediately with no restrictions).',
    kind: 'builtin',
    modeOverride: 'full_access',
    promptPrefix: '',
  },
  {
    id: 'ui',
    command: 'ui',
    description: 'Launch or open the UI in Agent Browser, inspect layout visually via screenshot, and verify.',
    kind: 'builtin',
    promptPrefix: 'Open this UI in the built-in Lumas Agent Browser, use browser_inspect + browser_screenshot to inspect its visual appearance carefully, and fix or verify everything:\n',
  },
  {
    id: 'fix',
    command: 'fix',
    description: 'Diagnose build, runtime, or test errors and fix the root cause end-to-end.',
    kind: 'builtin',
    promptPrefix: 'Diagnose the root cause of this error, fix it cleanly without workarounds, and verify the fix:\n',
  },
  {
    id: 'review',
    command: 'review',
    description: 'Review recent changes or project files for bugs, regressions, and security issues.',
    kind: 'builtin',
    promptPrefix: 'Review the workspace/changes carefully for bugs, edge cases, regressions, and security gaps:\n',
    defaultPrompt: 'Review the current workspace changes for bugs, edge cases, and regressions.',
  },
  {
    id: 'btw',
    command: 'btw',
    description: 'Ask a quick question directly without running workspace tools.',
    kind: 'builtin',
    modeOverride: 'chat',
    promptPrefix: 'Answer concisely and directly:\n',
  },
  {
    id: 'compact',
    command: 'compact',
    description: 'Summarize conversation history into key state, files, and next steps.',
    kind: 'builtin',
    modeOverride: 'chat',
    defaultPrompt: 'Summarize our conversation so far concisely: key decisions, modified files, verified outcomes, and exact remaining steps.',
    promptPrefix: 'Summarize our conversation so far concisely: key decisions, modified files, verified outcomes, and exact remaining steps.\n',
  },
  {
    id: 'new',
    command: 'new',
    description: 'Start a fresh chat session.',
    kind: 'builtin',
    instant: 'new',
  },
  {
    id: 'skills',
    command: 'skills',
    description: 'Open custom Skills manager.',
    kind: 'builtin',
    instant: 'skills',
  },
  {
    id: 'control',
    command: 'control',
    description: 'Control PC — moves mouse, types, hotkeys & apps. Esc to stop.',
    kind: 'builtin',
    modeOverride: 'agent',
    defaultPrompt: 'Scan my desktop with computer_control(action="screenshot") and report what windows and apps are open.',
    promptPrefix: 'Use `computer_control` to control my Windows computer and complete this task directly (use mouse clicks, typing, hotkeys, and app automation):\n',
  },
  {
    id: 'voice',
    command: 'voice',
    description: 'Open voice chat to dictate a message and hear the reply.',
    kind: 'builtin',
    instant: 'voice',
  },
  {
    id: 'image',
    command: 'image',
    description: 'Generate high-quality AI images, illustrations, or concept art from a text prompt.',
    kind: 'builtin',
    promptPrefix: 'Generate a high-quality visual image using the generate_image tool based on this prompt:\n',
    defaultPrompt: 'Generate a stunning concept artwork of a futuristic cyberpunk city with neon lights and flying cars at night.',
  },
]

function slugifyCommand(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'skill'
}

export function buildSlashCatalog(
  customSkills: NonNullable<AppSettings['customSkills']> = [],
  workflows: NonNullable<AppSettings['workflows']> = [],
): SlashCommandItem[] {
  const skillItems: SlashCommandItem[] = customSkills
    .filter(skill => skill.enabled)
    .map(skill => ({
      id: `skill-${skill.id}`,
      command: slugifyCommand(skill.name),
      description: skill.description || `Apply skill: ${skill.name}`,
      kind: 'skill',
      promptPrefix: `Follow skill "${skill.name}":\n${skill.instructions}\n\nTask:\n`,
    }))

  const workflowItems: SlashCommandItem[] = workflows.map(wf => ({
    id: `wf-${wf.id}`,
    command: slugifyCommand(wf.name),
    description: wf.prompt.slice(0, 90),
    kind: 'workflow',
    defaultPrompt: wf.prompt,
    promptPrefix: `${wf.prompt}\n\n`,
  }))

  return [...BUILTIN_SLASH_COMMANDS, ...skillItems, ...workflowItems]
}

export function extractSlashQuery(draft: string): string | null {
  const match = /^\s*\/([^\s\n]*)$/.exec(draft)
  return match ? match[1].toLowerCase() : null
}

export function filterSlashCommands(items: SlashCommandItem[], query: string): SlashCommandItem[] {
  if (!query) return items
  return items.filter(
    item =>
      item.command.toLowerCase().includes(query) ||
      item.description.toLowerCase().includes(query),
  )
}

export function resolveSlashCommandSubmission(
  rawText: string,
  catalog: SlashCommandItem[],
): {
  matched?: SlashCommandItem
  content: string
  modeOverride?: ChatMode
  intelligenceOverride?: IntelligenceLevel
  instant?: 'new' | 'skills' | 'control' | 'voice'
} {
  const match = /^\s*\/([^\s\n]+)(?:\s+([\s\S]*))?$/.exec(rawText)
  if (!match) return { content: rawText.trim() }
  const cmdName = match[1].toLowerCase()
  const rest = (match[2] ?? '').trim()
  const item = catalog.find(entry => entry.command.toLowerCase() === cmdName)
  if (!item) return { content: rawText.trim() }
  if (item.instant) return { matched: item, content: '', instant: item.instant }

  const body = rest || item.defaultPrompt || ''
  const content = item.promptPrefix
    ? (rest ? `${item.promptPrefix}${rest}` : (item.defaultPrompt || rawText.trim()))
    : body
  return {
    matched: item,
    content: content.trim(),
    modeOverride: item.modeOverride,
    intelligenceOverride: item.intelligenceOverride,
  }
}

function commandIcon(item: SlashCommandItem) {
  if (item.kind === 'skill') return <BookOpen size={14} />
  if (item.kind === 'workflow') return <Workflow size={14} />
  switch (item.id) {
    case 'goal': return <Target size={14} />
    case 'plan': return <ListChecks size={14} />
    case 'grill-me': return <MessageCircleQuestion size={14} />
    case 'browser': return <Globe size={14} />
    case 'boost': return <Zap size={14} />
    case 'full': return <ShieldAlert size={14} />
    case 'ui': return <Eye size={14} />
    case 'fix': return <Bug size={14} />
    case 'review': return <SearchCheck size={14} />
    case 'compact': return <Minimize2 size={14} />
    case 'new': return <PlusSquare size={14} />
    case 'skills': return <BookOpen size={14} />
    case 'control': return <Mouse size={14} />
    case 'voice': return <Mic size={14} />
    case 'image': return <ImageIcon size={14} />
    default: return <FileCode2 size={14} />
  }
}

export function SlashCommandMenu({
  items,
  activeIndex,
  onHover,
  onSelect,
}: {
  items: SlashCommandItem[]
  activeIndex: number
  onHover: (index: number) => void
  onSelect: (item: SlashCommandItem) => void
}) {
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[data-active="true"]')
    active?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  if (items.length === 0) return null

  return (
    <div ref={listRef} className="slash-menu" role="listbox" aria-label="Slash commands">
      {items.map((item, idx) => (
        <button
          key={item.id}
          type="button"
          role="option"
          aria-selected={idx === activeIndex}
          data-active={idx === activeIndex ? 'true' : undefined}
          className={`slash-item${idx === activeIndex ? ' active' : ''}`}
          onMouseEnter={() => onHover(idx)}
          onMouseDown={(event) => {
            event.preventDefault()
            onSelect(item)
          }}
        >
          <span className="slash-icon">{commandIcon(item)}</span>
          <strong className="slash-name">/{item.command}</strong>
          <span className="slash-desc">{item.description}</span>
        </button>
      ))}
    </div>
  )
}
