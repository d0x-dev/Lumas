import type { ReactNode } from 'react'
import type { ProviderKind } from '@shared/contracts'

export const POPULAR_PROVIDER_KINDS: readonly ProviderKind[] = [
  'antigravity',
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'nvidia',
  'cloudflare',
  'pollinations',
  'vercel',
  'deepseek',
  'groq',
  'xai',
  'ollama',
]

export const PROVIDER_SUMMARIES: Partial<Record<ProviderKind, string>> = {
  antigravity: 'Local Antigravity bridge relay on 127.0.0.1:11435.',
  openai: 'GPT-5, o-series, GPT-4.1 and Responses API models.',
  openai_api: 'Standard OpenAI /v1/chat/completions endpoint.',
  openai_codex: 'ChatGPT Codex cloud session endpoint.',
  anthropic: 'Claude Opus, Sonnet and Haiku models.',
  gemini: 'Gemini 2.5 Pro, Flash and Flash-Lite.',
  vertex: 'Google Cloud Vertex AI Gemini models.',
  openrouter: 'Access hundreds of models through one unified API.',
  nvidia: 'Hosted Nemotron, Llama, DeepSeek and vision models.',
  vercel: "Vercel's multi-provider AI gateway.",
  deepseek: 'DeepSeek chat, coding and reasoning models.',
  groq: 'Ultra-low-latency LPU inference for open models.',
  pollinations: 'Free and unlimited AI image generation with Flux, Turbo and Anime.',
  xai: 'Grok frontier chat, vision and reasoning models.',
  mistral: 'Mistral Large, Small and Pixtral models.',
  mistral_codestral: 'Dedicated Codestral code completion & FIM API.',
  github_copilot: 'GitHub Copilot model gateway.',
  azure_openai: 'Enterprise Azure OpenAI deployments.',
  bedrock: 'AWS Bedrock multi-model foundation API.',
  cloudflare: 'Cloudflare Workers AI edge inference.',
  together: 'Open-weights Llama, Qwen and DeepSeek cluster.',
  fireworks: 'Fast production open-weights model hosting.',
  deepinfra: 'Scalable serverless inference for open models.',
  cerebras: 'Wafer-scale high-speed inference engine.',
  sambanova: 'Fast SambaNova RDU inference cloud.',
  cohere: 'Command R+ enterprise reasoning & RAG models.',
  huggingface: 'Hugging Face serverless Inference Providers.',
  alibaba_cloud: 'Alibaba Cloud Model Studio Qwen endpoints.',
  qwencloud: 'QwenCloud Token Plan endpoint.',
  qwencloud_coding: 'QwenCloud Coding Plan endpoint.',
  kimi: 'Moonshot AI Kimi long-context models.',
  kimi_code: 'Kimi for Coding dedicated endpoint.',
  minimax: 'MiniMax reasoning and chat models.',
  zai: 'Z.ai Coding Plan GLM models.',
  zai_api: 'Z.ai general GLM API.',
  siliconflow: 'SiliconFlow hosted open-weight models.',
  nebius: 'Nebius Token Factory AI inference.',
  chutes: 'Chutes decentralized AI inference.',
  featherless: 'Featherless unlimited open-model hosting.',
  novita: 'Novita AI serverless LLM endpoints.',
  wandb: 'Weights & Biases Inference endpoints.',
  opencode_zen: 'OpenCode Zen curated coding router.',
  opencode_go: 'OpenCode Go fast inference API.',
  kilo: 'Kilo Gateway multi-model router.',
  ollama_cloud: 'Ollama hosted cloud models.',
  ollama: 'Local open-weight models via Ollama.',
  lmstudio: 'Local models served by LM Studio.',
  llamacpp: 'Local llama.cpp OpenAI-compatible server.',
  cline_pass: 'ClinePass multi-model gateway.',
  custom: 'Custom OpenAI-compatible REST endpoint.',
} as Partial<Record<ProviderKind, string>>

type BrandTone = { bg: string; fg: string; border?: string }

function getBrandTone(kind: ProviderKind): BrandTone {
  switch (kind) {
    case 'openai':
    case 'openai_api':
    case 'openai_codex':
      return { bg: '#15181c', fg: '#f4f4f5', border: '#2f343d' }
    case 'anthropic':
      return { bg: '#cf7453', fg: '#ffffff' }
    case 'gemini':
    case 'vertex':
      return { bg: '#f6f7f9', fg: '#1a73e8' }
    case 'openrouter':
      return { bg: '#201e3b', fg: '#e5e7eb', border: '#383469' }
    case 'nvidia':
      return { bg: '#192a17', fg: '#76b900', border: '#2e4e28' }
    case 'vercel':
      return { bg: '#09090b', fg: '#ffffff', border: '#27272a' }
    case 'deepseek':
      return { bg: '#142442', fg: '#5aa2ff', border: '#244178' }
    case 'groq':
      return { bg: '#2c1714', fg: '#f55036', border: '#4d2620' }
    case 'pollinations':
      return { bg: '#181226', fg: '#b388ff', border: '#3b2b5c' }
    case 'xai':
      return { bg: '#111113', fg: '#ffffff', border: '#2c2c31' }
    case 'mistral':
    case 'mistral_codestral':
      return { bg: '#2b1c12', fg: '#ff8205', border: '#4f331d' }
    case 'cloudflare':
      return { bg: '#2b1b11', fg: '#f38020', border: '#543318' }
    case 'azure_openai':
      return { bg: '#12253b', fg: '#38bdf8', border: '#1d4066' }
    case 'bedrock':
      return { bg: '#231f1a', fg: '#ff9900', border: '#473c2e' }
    case 'github_copilot':
      return { bg: '#161b22', fg: '#f0f6fc', border: '#30363d' }
    case 'huggingface':
      return { bg: '#2e2612', fg: '#ffd21e', border: '#59481d' }
    case 'ollama':
    case 'ollama_cloud':
      return { bg: '#1d1e20', fg: '#fafafa', border: '#33363b' }
    case 'lmstudio':
      return { bg: '#1d1833', fg: '#a78bfa', border: '#372d60' }
    case 'llamacpp':
      return { bg: '#221c19', fg: '#e5a97f', border: '#42342d' }
    case 'antigravity':
      return { bg: '#241e2f', fg: '#c4a6ef', border: '#463861' }
    case 'together':
      return { bg: '#15253a', fg: '#60a5fa', border: '#254266' }
    case 'fireworks':
      return { bg: '#2a1830', fg: '#c084fc', border: '#4e285b' }
    case 'cerebras':
      return { bg: '#291a16', fg: '#fb923c', border: '#4d2f27' }
    case 'cohere':
      return { bg: '#182924', fg: '#4ade80', border: '#2a4a3f' }
    case 'alibaba_cloud':
    case 'qwencloud':
    case 'qwencloud_coding':
      return { bg: '#211c3a', fg: '#818cf8', border: '#3a3269' }
    case 'kimi':
    case 'kimi_code':
      return { bg: '#161b26', fg: '#e2e8f0', border: '#2b3448' }
    case 'zai':
    case 'zai_api':
      return { bg: '#14242b', fg: '#38bdf8', border: '#22414e' }
    default:
      return { bg: 'var(--surface-raised)', fg: 'var(--text-soft)', border: 'var(--line-strong)' }
  }
}

function renderBrandMark(kind: ProviderKind, name: string): ReactNode {
  switch (kind) {
    case 'openai':
    case 'openai_api':
    case 'openai_codex':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3.2c2.2 0 4.1 1.4 4.7 3.4 2 .4 3.5 2.1 3.5 4.2 0 1.4-.7 2.7-1.7 3.5.4 2-.7 4-2.6 4.7-1.5.6-3.1.2-4.2-.8-1.1 1-2.8 1.4-4.2.8-1.9-.7-3-2.7-2.6-4.7-1-.8-1.7-2.1-1.7-3.5 0-2.1 1.5-3.8 3.5-4.2C7.9 4.6 9.8 3.2 12 3.2Z" />
          <polygon points="12,8.4 15.1,10.2 15.1,13.8 12,15.6 8.9,13.8 8.9,10.2" />
        </svg>
      )
    case 'anthropic':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor">
          <path d="M14.3 5h-2.5L6.5 19h2.6l1.1-3.1h5.6l1.1 3.1h2.6L14.3 5Zm-3.2 8.7 1.9-5.4 1.9 5.4h-3.8Z" />
        </svg>
      )
    case 'gemini':
    case 'vertex':
      return (
        <svg viewBox="0 0 24 24">
          <path fill="#4285F4" d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4c-.2 1.2-.9 2.3-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3Z" />
          <path fill="#34A853" d="M12 21.8c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.9-1.8-5.7-4.2H3v2.6c1.6 3.2 5 5.5 9 5.5Z" />
          <path fill="#FBBC05" d="M6.3 13.7c-.2-.6-.3-1.2-.3-1.9s.1-1.3.3-1.9V7.3H3C2.4 8.7 2 10.2 2 11.8s.4 3.1 1 4.5l3.3-2.6Z" />
          <path fill="#EA4335" d="M12 5.9c1.5 0 2.8.5 3.8 1.5l2.8-2.8C16.9 3 14.7 2 12 2 8 2 4.6 4.3 3 7.5l3.3 2.6C7.1 7.7 9.4 5.9 12 5.9Z" />
        </svg>
      )
    case 'openrouter':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="6" cy="12" r="2.2" fill="currentColor" stroke="none" />
          <circle cx="17.5" cy="7" r="2.2" fill="currentColor" stroke="none" />
          <circle cx="17.5" cy="17" r="2.2" fill="currentColor" stroke="none" />
          <path d="M8.2 12h2.6l4.6-4.2M10.8 12l4.6 4.2" />
        </svg>
      )
    case 'nvidia':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M3.5 12c2.8-4.5 6.8-6.2 11-5.2 3.2.8 5.2 2.8 6 5.2-.9 2.6-3.1 4.5-6.2 5-3.9.6-7.6-1.2-10.8-5Z" />
          <path d="M9.5 12c1.2-1.8 3.2-2.4 5-1.5 1.3.7 2 1.8 2 1.8s-.9 1.6-2.8 1.8c-1.8.2-3.4-.9-4.2-2.1Z" />
        </svg>
      )
    case 'vercel':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor">
          <polygon points="12,5 20.5,19 3.5,19" />
        </svg>
      )
    case 'xai':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor">
          <path d="M17.5 4h2.8l-6.1 7.1L21 20h-5.4l-4.2-5.5L6.5 20H3.7l6.5-7.6L3.3 4h5.5l3.8 5 4.9-5Z" />
        </svg>
      )
    case 'groq':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="11.5" r="5.5" />
          <path d="M17.5 11.5v5.5a3.5 3.5 0 0 1-5 3.2" />
        </svg>
      )
    case 'deepseek':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.5 14.5c2.2 3 6.2 4.2 10 3.2 3.1-.8 5.3-3.1 5.5-5.7.1-2-1.2-3.8-3.3-4.2-1.9-.4-3.6.7-4.5 2.2-1.2-1.9-3.6-2.8-5.7-2-1.8.7-2.8 2.6-2.4 4.5.1.7.2 1.4.4 2Z" />
          <circle cx="15.8" cy="11.4" r="1" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'mistral':
    case 'mistral_codestral':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor">
          <rect x="4" y="5" width="4" height="3.2" />
          <rect x="16" y="5" width="4" height="3.2" />
          <rect x="4" y="9.4" width="7.2" height="3.2" />
          <rect x="12.8" y="9.4" width="7.2" height="3.2" />
          <rect x="4" y="13.8" width="16" height="3.2" />
          <rect x="4" y="18.2" width="4" height="2" />
          <rect x="10" y="18.2" width="4" height="2" />
          <rect x="16" y="18.2" width="4" height="2" />
        </svg>
      )
    case 'cloudflare':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6.8 17.5h11a3.2 3.2 0 0 0 .4-6.4 4.8 4.8 0 0 0-9.2-1.2A3.7 3.7 0 0 0 6.8 17.5Z" />
        </svg>
      )
    case 'github_copilot':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4.5" y="8" width="15" height="9.5" rx="4.5" />
          <circle cx="9.2" cy="12.7" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="14.8" cy="12.7" r="1.3" fill="currentColor" stroke="none" />
          <path d="M9.5 6.5h5" />
        </svg>
      )
    case 'azure_openai':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor">
          <path d="M13.2 4.5 6.5 18.8h4l1.4-3.1h4.9l1.3 3.1h3.2L13.2 4.5Zm-.8 8.3 1.9-4.3 1.8 4.3h-3.7Z" />
        </svg>
      )
    case 'bedrock':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="12,4 19.5,8.2 19.5,16 12,20 4.5,16 4.5,8.2" />
          <path d="M4.5 8.2 12 12.2l7.5-4M12 12.2V20" />
        </svg>
      )
    case 'huggingface':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <circle cx="12" cy="12" r="7.5" />
          <circle cx="9.4" cy="10.2" r="1" fill="currentColor" stroke="none" />
          <circle cx="14.6" cy="10.2" r="1" fill="currentColor" stroke="none" />
          <path d="M8.8 14c1 1.3 2.1 1.8 3.2 1.8s2.2-.5 3.2-1.8" />
        </svg>
      )
    case 'ollama':
    case 'ollama_cloud':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M7.5 18.5v-4.2c0-2.6 1.8-5.3 4.5-5.3s4.5 2.7 4.5 5.3v4.2" />
          <path d="M9 9.2 8.2 5.2l2.3 2.4M15 9.2l.8-4-2.3 2.4" />
          <circle cx="10.4" cy="13.2" r=".9" fill="currentColor" stroke="none" />
          <circle cx="13.6" cy="13.2" r=".9" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'antigravity':
      return (
        <svg viewBox="0 0 100 100" fill="none">
          <path d="M50 10 A40 40 0 1 0 88.5 60.5" stroke="currentColor" strokeWidth="11" strokeLinecap="round" />
          <path d="M55 21 C56 37 62 43 78 44 C62 45 56 51 55 67 C54 51 48 45 32 44 C48 43 54 37 55 21 Z" fill="currentColor" />
          <circle cx="81" cy="21" r="7" fill="currentColor" />
        </svg>
      )
    case 'pollinations':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.93 4.93l2.12 2.12M16.95 16.95l2.12 2.12M4.93 19.07l2.12-2.12M16.95 7.05l2.12-2.12" />
        </svg>
      )
    case 'custom':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 7 4.5 12 8 17M16 7l3.5 5L16 17M13.5 5.5l-3 13" />
        </svg>
      )
    default: {
      const letter = (name.trim().charAt(0) || '?').toUpperCase()
      return <span className="provider-logo-letter">{letter}</span>
    }
  }
}

export function ProviderBrandIcon({
  kind,
  name,
  size = 34,
}: {
  kind: ProviderKind
  name: string
  size?: number
}) {
  const tone = getBrandTone(kind)
  return (
    <div
      className="provider-logo"
      style={{
        width: size,
        height: size,
        background: tone.bg,
        color: tone.fg,
        borderColor: tone.border ?? 'transparent',
      }}
      aria-hidden="true"
    >
      {renderBrandMark(kind, name)}
    </div>
  )
}
