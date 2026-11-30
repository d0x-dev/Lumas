import { PROVIDER_PRESETS, type ProviderKind, type ProviderPresetMeta, type ProviderProtocol } from '../../../src/shared/contracts'

export type ReasoningStyle =
  | { mode: 'none' }
  | { mode: 'effort'; field?: string; useExtraBody?: boolean; maxEffort?: 'high'; disabledValue?: string | false; enabledValue?: string | true }
  | { mode: 'reasoning_object'; supportsBudget?: boolean }
  | { mode: 'thinking_object'; clearThinkingFalse?: boolean }
  | { mode: 'chat_template'; field: 'thinking' | 'enable_thinking' }
  | { mode: 'enable_thinking_body' }
  | { mode: 'reasoning_split' }
  | { mode: 'llamacpp_budget' }

export type ListingStrategy =
  | { mode: 'openai_models'; path?: string; queryParams?: Record<string, string>; collectionField?: string | null; idField?: string; paginate?: boolean; includeAdditional?: string[] }
  | { mode: 'deepinfra' }
  | { mode: 'together' }
  | { mode: 'xai' }
  | { mode: 'cline_pass' }
  | { mode: 'opencode'; section: 'opencode' | 'opencode-go' }
  | { mode: 'cloudflare' }
  | { mode: 'alibaba' }
  | { mode: 'ollama' }
  | { mode: 'vertex' }
  | { mode: 'anthropic' }
  | { mode: 'gemini' }
  | { mode: 'none' }

export interface ProviderPreset extends ProviderPresetMeta {
  normalizeV1?: boolean
  reasoningStyle: ReasoningStyle
  listing: ListingStrategy
  reasoningDeltaPrimary?: 'reasoning' | 'reasoning_content'
  userAgent?: string
  excludedModelIds?: ReadonlySet<string>
}

export const NVIDIA_HOSTED_MODEL_EXCLUSIONS: ReadonlySet<string> = new Set([
  'nvidia/nemotron-3-super-120b-a12b',
  '01-ai/yi-large',
  'adept/fuyu-8b',
  'ai21labs/jamba-1.5-large-instruct',
  'aisingapore/sea-lion-7b-instruct',
  'bigcode/starcoder2-15b',
  'databricks/dbrx-instruct',
  'deepseek-ai/deepseek-coder-6.7b-instruct',
  'google/codegemma-1.1-7b',
  'google/codegemma-7b',
  'google/deplot',
  'google/gemma-2b',
  'google/gemma-3-12b-it',
  'google/gemma-3-4b-it',
  'google/recurrentgemma-2b',
  'ibm/granite-3.0-3b-a800m-instruct',
  'ibm/granite-3.0-8b-instruct',
  'ibm/granite-34b-code-instruct',
  'ibm/granite-8b-code-instruct',
  'meta/codellama-70b',
  'meta/llama2-70b',
  'meta/muse-glimmer-30b',
  'microsoft/kosmos-2',
  'microsoft/phi-3-vision-128k-instruct',
  'microsoft/phi-3.5-moe-instruct',
  'mistralai/codestral-22b-instruct-v0.1',
  'mistralai/mistral-7b-instruct-v0.3',
  'mistralai/mistral-large',
  'mistralai/mistral-large-2-instruct',
  'mistralai/mixtral-8x22b-v0.1',
  'moonshotai/kimi-k2.6',
  'nv-mistralai/mistral-nemo-12b-instruct',
  'nvidia/cosmos-reason2-8b',
  'nvidia/embed-qa-4',
  'nvidia/llama-3.1-nemotron-51b-instruct',
  'nvidia/llama-3.1-nemotron-70b-instruct',
  'nvidia/llama-3.1-nemotron-ultra-253b-v1',
  'nvidia/llama-3.2-nemoretriever-1b-vlm-embed-v1',
  'nvidia/llama-3.2-nv-embedqa-1b-v1',
  'nvidia/llama3-chatqa-1.5-70b',
  'nvidia/mistral-nemo-minitron-8b-8k-instruct',
  'nvidia/nemotron-4-340b-instruct',
  'nvidia/nemotron-4-340b-reward',
  'nvidia/nemotron-nano-3-30b-a3b',
  'nvidia/neva-22b',
  'nvidia/nv-embedqa-mistral-7b-v2',
  'nvidia/nvclip',
  'nvidia/riva-translate-4b-instruct',
  'nvidia/vila',
  'snowflake/arctic-embed-l',
  'writer/palmyra-creative-122b',
  'writer/palmyra-fin-70b-32k',
  'writer/palmyra-med-70b',
  'writer/palmyra-med-70b-32k',
  'zyphra/zamba2-7b-instruct',
  'nvidia/ising-calibration-1-35b-a3b',
  'nvidia/ai-synthetic-video-detector',
  'nvidia/llama-nemotron-embed-vl-1b-v2',
  'nvidia/nemotron-3-embed-1b',
])

const PRESET_OVERRIDES: Partial<Record<ProviderKind, Partial<Omit<ProviderPreset, keyof ProviderPresetMeta>>>> = {
  openai: { reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'medium' } },
  openai_api: { reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'medium' } },
  openai_codex: { reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'medium' } },
  anthropic: { reasoningStyle: { mode: 'none' }, listing: { mode: 'anthropic' } },
  gemini: { reasoningStyle: { mode: 'none' }, listing: { mode: 'gemini' } },
  vertex: { reasoningStyle: { mode: 'effort', maxEffort: 'high' }, listing: { mode: 'vertex' } },
  nvidia: { reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'high' }, excludedModelIds: NVIDIA_HOSTED_MODEL_EXCLUSIONS },
  openrouter: { reasoningStyle: { mode: 'reasoning_object' }, reasoningDeltaPrimary: 'reasoning' },
  cline_pass: { reasoningStyle: { mode: 'none' }, listing: { mode: 'cline_pass' }, reasoningDeltaPrimary: 'reasoning' },
  xai: { reasoningStyle: { mode: 'none' }, listing: { mode: 'xai' } },
  alibaba_cloud: { reasoningStyle: { mode: 'none' }, listing: { mode: 'alibaba' } },
  together: { reasoningStyle: { mode: 'none' }, listing: { mode: 'together' }, reasoningDeltaPrimary: 'reasoning' },
  deepinfra: { reasoningStyle: { mode: 'effort', useExtraBody: true, disabledValue: 'none', enabledValue: 'high' }, listing: { mode: 'deepinfra' } },
  siliconflow: { reasoningStyle: { mode: 'none' }, listing: { mode: 'openai_models', queryParams: { sub_type: 'chat' } } },
  nebius: { reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'high' }, listing: { mode: 'openai_models', queryParams: { verbose: 'true' } } },
  featherless: {
    reasoningStyle: { mode: 'chat_template', field: 'enable_thinking' },
    listing: { mode: 'openai_models', queryParams: { capabilities: 'chat,tool-use', available_on_current_plan: 'true', status: 'active', per_page: '1000' }, paginate: true },
  },
  agnes: { reasoningStyle: { mode: 'chat_template', field: 'enable_thinking' } },
  zenmux: { reasoningStyle: { mode: 'reasoning_object' }, reasoningDeltaPrimary: 'reasoning' },
  wandb: { reasoningStyle: { mode: 'chat_template', field: 'enable_thinking' }, reasoningDeltaPrimary: 'reasoning' },
  azure_openai: { reasoningStyle: { mode: 'effort', maxEffort: 'high', disabledValue: 'none', enabledValue: 'medium' }, listing: { mode: 'none' } },
  opencode_zen: { reasoningStyle: { mode: 'effort' }, listing: { mode: 'opencode', section: 'opencode' } },
  opencode_go: { reasoningStyle: { mode: 'effort' }, listing: { mode: 'opencode', section: 'opencode-go' } },
  vercel: { reasoningStyle: { mode: 'reasoning_object' } },
  bedrock: { normalizeV1: true, reasoningStyle: { mode: 'none' } },
  cohere: { reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'high' } },
  wafer: { reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'high' } },
  kimi: { reasoningStyle: { mode: 'thinking_object' } },
  kimi_code: { reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'high' }, userAgent: 'free-claude-code' },
  minimax: { reasoningStyle: { mode: 'reasoning_split' } },
  cerebras: { reasoningStyle: { mode: 'effort', maxEffort: 'high', disabledValue: 'none', enabledValue: 'medium' }, reasoningDeltaPrimary: 'reasoning' },
  sambanova: { reasoningStyle: { mode: 'effort', maxEffort: 'high', enabledValue: 'medium' } },
  fireworks: { reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'high' } },
  novita: { reasoningStyle: { mode: 'enable_thinking_body' } },
  deepseek: { reasoningStyle: { mode: 'thinking_object' } },
  cloudflare: { reasoningStyle: { mode: 'chat_template', field: 'thinking' }, listing: { mode: 'cloudflare' }, reasoningDeltaPrimary: 'reasoning' },
  zai: { reasoningStyle: { mode: 'thinking_object', clearThinkingFalse: true } },
  zai_api: { reasoningStyle: { mode: 'thinking_object', clearThinkingFalse: true } },
  nararoute: { reasoningStyle: { mode: 'effort', maxEffort: 'high', enabledValue: 'medium' } },
  poolside: { reasoningStyle: { mode: 'chat_template', field: 'enable_thinking' } },
  llm7: { reasoningStyle: { mode: 'none' }, listing: { mode: 'openai_models', includeAdditional: ['default', 'fast', 'pro'] } },
  lightning: { reasoningStyle: { mode: 'effort', maxEffort: 'high', disabledValue: 'none', enabledValue: 'medium' } },
  experiential: { reasoningStyle: { mode: 'effort', maxEffort: 'high', enabledValue: 'medium' } },
  cheaperinference: { reasoningStyle: { mode: 'effort', maxEffort: 'high', enabledValue: 'medium' }, listing: { mode: 'openai_models', queryParams: { type: 'text', streaming: 'true' } } },
  orcarouter: { reasoningStyle: { mode: 'effort', maxEffort: 'high', enabledValue: 'medium' } },
  atlascloud: { reasoningStyle: { mode: 'effort', maxEffort: 'high', enabledValue: 'high' } },
  xkiro: { reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'high' } },
  opper: { reasoningStyle: { mode: 'effort', maxEffort: 'high', enabledValue: 'medium' } },
  ollama_cloud: { reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'high' }, reasoningDeltaPrimary: 'reasoning' },
  lmstudio: { normalizeV1: true, reasoningStyle: { mode: 'effort', maxEffort: 'high', useExtraBody: true, disabledValue: 'none', enabledValue: 'high' } },
  llamacpp: { normalizeV1: true, reasoningStyle: { mode: 'llamacpp_budget' } },
  ollama: { normalizeV1: true, reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'high' }, listing: { mode: 'ollama' }, reasoningDeltaPrimary: 'reasoning' },
  groq: { reasoningStyle: { mode: 'effort', disabledValue: 'none', enabledValue: 'medium' } },
  pollinations: { reasoningStyle: { mode: 'none' }, listing: { mode: 'none' } },
}

export const PROVIDER_CATALOG: Record<ProviderKind, ProviderPreset> = Object.fromEntries(
  PROVIDER_PRESETS.map((meta) => {
    const override = PRESET_OVERRIDES[meta.kind] || {}
    const defaultListing: ListingStrategy =
      meta.protocol === 'anthropic'
        ? { mode: 'anthropic' }
        : meta.protocol === 'gemini'
          ? { mode: 'gemini' }
          : { mode: 'openai_models' }
    const preset: ProviderPreset = {
      ...meta,
      reasoningStyle: override.reasoningStyle ?? { mode: 'none' },
      listing: override.listing ?? defaultListing,
      normalizeV1: override.normalizeV1,
      reasoningDeltaPrimary: override.reasoningDeltaPrimary,
      userAgent: override.userAgent,
      excludedModelIds: override.excludedModelIds,
    }
    return [meta.kind, preset]
  }),
) as Record<ProviderKind, ProviderPreset>

export function getProviderPreset(kind: ProviderKind): ProviderPreset {
  return PROVIDER_CATALOG[kind] ?? PROVIDER_CATALOG.custom
}
