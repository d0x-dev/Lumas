export type ProviderKind =
  | 'openai'
  | 'openai_api'
  | 'openai_codex'
  | 'github_copilot'
  | 'anthropic'
  | 'gemini'
  | 'vertex'
  | 'azure_openai'
  | 'bedrock'
  | 'nvidia'
  | 'cloudflare'
  | 'openrouter'
  | 'deepseek'
  | 'groq'
  | 'pollinations'
  | 'together'
  | 'fireworks'
  | 'mistral'
  | 'mistral_codestral'
  | 'cerebras'
  | 'sambanova'
  | 'deepinfra'
  | 'siliconflow'
  | 'nebius'
  | 'chutes'
  | 'featherless'
  | 'novita'
  | 'xai'
  | 'alibaba_cloud'
  | 'qwencloud'
  | 'qwencloud_coding'
  | 'opencode_zen'
  | 'opencode_go'
  | 'vercel'
  | 'huggingface'
  | 'cohere'
  | 'wafer'
  | 'kimi'
  | 'kimi_code'
  | 'kilo'
  | 'minimax'
  | 'zai'
  | 'zai_api'
  | 'agnes'
  | 'zenmux'
  | 'wandb'
  | 'tokenrouter'
  | 'nararoute'
  | 'poolside'
  | 'llm7'
  | 'scaleway'
  | 'lightning'
  | 'experiential'
  | 'cheaperinference'
  | 'orcarouter'
  | 'atlascloud'
  | 'xkiro'
  | 'opper'
  | 'cline_pass'
  | 'ollama_cloud'
  | 'ollama'
  | 'lmstudio'
  | 'llamacpp'
  | 'antigravity'
  | 'custom'

export type ProviderProtocol = 'openai' | 'openai_responses' | 'anthropic' | 'gemini'
export type ProviderCategory = 'cloud' | 'local' | 'account' | 'custom'

export interface ProviderPresetMeta {
  kind: ProviderKind
  label: string
  category: ProviderCategory
  protocol: ProviderProtocol
  defaultBaseUrl: string
  defaultModelId: string
  requiresApiKey: boolean
  requiresAccountId?: boolean
  accountLabel?: string
  defaultRegion?: string
  websiteUrl?: string
  credentialUrl?: string
  setupNote?: string
  localProbePath?: string
}

export const PROVIDER_PRESETS: readonly ProviderPresetMeta[] = [
  {
    kind: 'nvidia',
    label: 'NVIDIA NIM',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModelId: 'nvidia/nemotron-3-ultra-550b-a55b',
    requiresApiKey: true,
    websiteUrl: 'https://build.nvidia.com/',
    credentialUrl: 'https://build.nvidia.com/settings/api-keys',
  },
  {
    kind: 'openrouter',
    label: 'OpenRouter',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModelId: 'openrouter/free',
    requiresApiKey: true,
    websiteUrl: 'https://openrouter.ai/',
    credentialUrl: 'https://openrouter.ai/keys',
  },
  {
    kind: 'pollinations',
    label: 'Pollinations AI',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://gen.pollinations.ai/image',
    defaultModelId: 'flux',
    requiresApiKey: true,
    websiteUrl: 'https://pollinations.ai/',
    credentialUrl: 'https://enter.pollinations.ai/keys',
    setupNote: 'Optional free API key for instant, unlimited image generation without IP rate limits.',
  },
  {
    kind: 'groq',
    label: 'Groq',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    defaultModelId: 'llama-3.3-70b-versatile',
    requiresApiKey: true,
    websiteUrl: 'https://groq.com/',
    credentialUrl: 'https://console.groq.com/keys',
  },
  {
    kind: 'cline_pass',
    label: 'ClinePass',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.cline.bot/api/v1',
    defaultModelId: 'cline-pass/kimi-k3',
    requiresApiKey: true,
    websiteUrl: 'https://cline.bot/',
    credentialUrl: 'https://app.cline.bot',
  },
  {
    kind: 'openai',
    label: 'OpenAI API',
    category: 'cloud',
    protocol: 'openai_responses',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModelId: 'gpt-4.1',
    requiresApiKey: true,
    websiteUrl: 'https://platform.openai.com/',
    credentialUrl: 'https://platform.openai.com/api-keys',
  },
  {
    kind: 'openai_api',
    label: 'OpenAI Chat Completions',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModelId: 'gpt-4.1',
    requiresApiKey: true,
    websiteUrl: 'https://platform.openai.com/',
    credentialUrl: 'https://platform.openai.com/api-keys',
  },
  {
    kind: 'openai_codex',
    label: 'OpenAI / ChatGPT Codex',
    category: 'account',
    protocol: 'openai_responses',
    defaultBaseUrl: 'https://chatgpt.com/backend-api/codex',
    defaultModelId: 'gpt-5.3-codex',
    requiresApiKey: true,
    websiteUrl: 'https://openai.com/',
    credentialUrl: 'https://learn.chatgpt.com/docs/auth',
    setupNote: 'Uses an OAuth/session bearer token against chatgpt.com Codex backend.',
  },
  {
    kind: 'anthropic',
    label: 'Anthropic',
    category: 'cloud',
    protocol: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModelId: 'claude-sonnet-4-20250514',
    requiresApiKey: true,
    websiteUrl: 'https://www.anthropic.com/',
    credentialUrl: 'https://platform.claude.com/settings/keys',
  },
  {
    kind: 'github_copilot',
    label: 'GitHub Copilot',
    category: 'account',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.githubcopilot.com',
    defaultModelId: 'gpt-4.1',
    requiresApiKey: true,
    websiteUrl: 'https://github.com/features/copilot',
    credentialUrl: 'https://docs.github.com/en/copilot',
    setupNote: 'Accepts a GitHub Copilot API/bearer token or local Copilot gateway URL.',
  },
  {
    kind: 'xai',
    label: 'xAI (Grok)',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultModelId: 'grok-4.5',
    requiresApiKey: true,
    websiteUrl: 'https://x.ai/',
    credentialUrl: 'https://console.x.ai/team/default/api-keys',
  },
  {
    kind: 'alibaba_cloud',
    label: 'Alibaba Cloud',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    defaultModelId: 'qwen-plus',
    requiresApiKey: true,
    websiteUrl: 'https://www.alibabacloud.com/en/product/modelstudio',
    credentialUrl: 'https://www.alibabacloud.com/help/en/model-studio/get-api-key',
  },
  {
    kind: 'qwencloud',
    label: 'QwenCloud Token Plan',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1',
    defaultModelId: 'qwen3.7-plus',
    requiresApiKey: true,
    websiteUrl: 'https://qwencloud.com/',
    credentialUrl: 'https://home.qwencloud.com/api-keys',
  },
  {
    kind: 'qwencloud_coding',
    label: 'QwenCloud Coding Plan',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://coding-intl.dashscope.aliyuncs.com/v1',
    defaultModelId: 'qwen3.7-plus',
    requiresApiKey: true,
    websiteUrl: 'https://qwencloud.com/',
    credentialUrl: 'https://home.qwencloud.com/api-keys',
  },
  {
    kind: 'together',
    label: 'Together AI',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.together.xyz/v1',
    defaultModelId: 'zai-org/GLM-5.2',
    requiresApiKey: true,
    websiteUrl: 'https://www.together.ai/',
    credentialUrl: 'https://api.together.ai/settings/api-keys',
  },
  {
    kind: 'deepinfra',
    label: 'DeepInfra',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.deepinfra.com/v1/openai',
    defaultModelId: 'deepseek-ai/DeepSeek-V4-Flash',
    requiresApiKey: true,
    websiteUrl: 'https://deepinfra.com/',
    credentialUrl: 'https://deepinfra.com/dash/api_keys',
  },
  {
    kind: 'siliconflow',
    label: 'SiliconFlow',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.siliconflow.com/v1',
    defaultModelId: 'Qwen/Qwen3-32B',
    requiresApiKey: true,
    websiteUrl: 'https://siliconflow.com/',
    credentialUrl: 'https://cloud.siliconflow.com/account/ak',
  },
  {
    kind: 'nebius',
    label: 'Nebius Token Factory',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.tokenfactory.nebius.com/v1',
    defaultModelId: 'Qwen/Qwen3-30B-A3B',
    requiresApiKey: true,
    websiteUrl: 'https://tokenfactory.nebius.com/',
    credentialUrl: 'https://tokenfactory.nebius.com/project/api-keys',
  },
  {
    kind: 'chutes',
    label: 'Chutes',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://llm.chutes.ai/v1',
    defaultModelId: 'Qwen/Qwen3-32B-TEE',
    requiresApiKey: true,
    websiteUrl: 'https://chutes.ai/',
    credentialUrl: 'https://chutes.ai/docs/getting-started/authentication',
  },
  {
    kind: 'featherless',
    label: 'Featherless AI',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.featherless.ai/v1',
    defaultModelId: 'Qwen/Qwen3-32B',
    requiresApiKey: true,
    websiteUrl: 'https://featherless.ai/',
    credentialUrl: 'https://featherless.ai/account/api-keys',
  },
  {
    kind: 'agnes',
    label: 'Agnes AI',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://apihub.agnes-ai.com/v1',
    defaultModelId: 'agnes-2.0-flash',
    requiresApiKey: true,
    websiteUrl: 'https://agnes-ai.com/',
    credentialUrl: 'https://agnes-ai.com/',
  },
  {
    kind: 'zenmux',
    label: 'ZenMux',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://zenmux.ai/api/v1',
    defaultModelId: 'deepseek/deepseek-v4-flash-free',
    requiresApiKey: true,
    websiteUrl: 'https://zenmux.ai/',
    credentialUrl: 'https://zenmux.ai/platform/pay-as-you-go',
  },
  {
    kind: 'wandb',
    label: 'W&B Inference',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.inference.wandb.ai/v1',
    defaultModelId: 'openai/gpt-oss-20b',
    requiresApiKey: true,
    websiteUrl: 'https://wandb.ai/site/inference/',
    credentialUrl: 'https://wandb.ai/settings',
  },
  {
    kind: 'azure_openai',
    label: 'Azure OpenAI',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://YOUR-RESOURCE-NAME.openai.azure.com/openai/v1',
    defaultModelId: '',
    requiresApiKey: true,
    websiteUrl: 'https://azure.microsoft.com/en-us/products/ai-services/openai-service/',
    credentialUrl: 'https://ai.azure.com/',
    setupNote: 'Set Base URL to your resource /openai/v1 endpoint and Model ID to your deployment name.',
  },
  {
    kind: 'gemini',
    label: 'Google Gemini',
    category: 'cloud',
    protocol: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModelId: 'gemini-2.5-pro',
    requiresApiKey: true,
    websiteUrl: 'https://ai.google.dev/',
    credentialUrl: 'https://aistudio.google.com/apikey',
  },
  {
    kind: 'vertex',
    label: 'Google Vertex AI',
    category: 'account',
    protocol: 'openai',
    defaultBaseUrl: 'https://aiplatform.googleapis.com',
    defaultModelId: 'google/gemini-2.5-pro',
    requiresApiKey: true,
    requiresAccountId: true,
    accountLabel: 'Google Cloud Project ID',
    defaultRegion: 'global',
    websiteUrl: 'https://cloud.google.com/vertex-ai',
    credentialUrl: 'https://cloud.google.com/docs/authentication/set-up-adc-local-dev-environment',
    setupNote: 'Requires Project ID (Account ID field), Region (default global), and an OAuth/ADC access token.',
  },
  {
    kind: 'deepseek',
    label: 'DeepSeek',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.deepseek.com',
    defaultModelId: 'deepseek-chat',
    requiresApiKey: true,
    websiteUrl: 'https://www.deepseek.com/',
    credentialUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    kind: 'mistral',
    label: 'Mistral',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    defaultModelId: 'devstral-small-latest',
    requiresApiKey: true,
    websiteUrl: 'https://mistral.ai/',
    credentialUrl: 'https://console.mistral.ai/',
  },
  {
    kind: 'mistral_codestral',
    label: 'Mistral Codestral',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://codestral.mistral.ai/v1',
    defaultModelId: 'codestral-latest',
    requiresApiKey: true,
    websiteUrl: 'https://mistral.ai/',
    credentialUrl: 'https://console.mistral.ai/',
  },
  {
    kind: 'opencode_zen',
    label: 'OpenCode Zen',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://opencode.ai/zen/v1',
    defaultModelId: 'gpt-5.3-codex',
    requiresApiKey: true,
    websiteUrl: 'https://opencode.ai/zen',
    credentialUrl: 'https://opencode.ai/auth',
  },
  {
    kind: 'opencode_go',
    label: 'OpenCode Go',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://opencode.ai/zen/go/v1',
    defaultModelId: 'minimax-m2.7',
    requiresApiKey: true,
    websiteUrl: 'https://opencode.ai/go',
    credentialUrl: 'https://opencode.ai/auth',
  },
  {
    kind: 'vercel',
    label: 'Vercel AI Gateway',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://ai-gateway.vercel.sh/v1',
    defaultModelId: 'openai/gpt-5.5',
    requiresApiKey: true,
    websiteUrl: 'https://vercel.com/ai-gateway',
    credentialUrl: 'https://vercel.com/docs/ai-gateway',
  },
  {
    kind: 'bedrock',
    label: 'Amazon Bedrock',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://bedrock-mantle.us-east-1.api.aws/v1',
    defaultModelId: 'openai.gpt-oss-120b',
    requiresApiKey: true,
    defaultRegion: 'us-east-1',
    websiteUrl: 'https://aws.amazon.com/bedrock/',
    credentialUrl: 'https://console.aws.amazon.com/bedrock/',
  },
  {
    kind: 'huggingface',
    label: 'Hugging Face',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://router.huggingface.co/v1',
    defaultModelId: 'Qwen/Qwen3-Coder-480B-A35B-Instruct:fastest',
    requiresApiKey: true,
    websiteUrl: 'https://huggingface.co/',
    credentialUrl: 'https://huggingface.co/settings/tokens',
  },
  {
    kind: 'cohere',
    label: 'Cohere',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.cohere.ai/compatibility/v1',
    defaultModelId: 'command-a-plus-05-2026',
    requiresApiKey: true,
    websiteUrl: 'https://cohere.com/',
    credentialUrl: 'https://dashboard.cohere.com/api-keys',
  },
  {
    kind: 'wafer',
    label: 'Wafer',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://pass.wafer.ai/v1',
    defaultModelId: 'DeepSeek-V4-Pro',
    requiresApiKey: true,
    websiteUrl: 'https://www.wafer.ai/',
    credentialUrl: 'https://www.wafer.ai/pass',
  },
  {
    kind: 'kimi',
    label: 'Kimi',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.moonshot.ai/v1',
    defaultModelId: 'kimi-k2.5',
    requiresApiKey: true,
    websiteUrl: 'https://www.kimi.com/',
    credentialUrl: 'https://platform.moonshot.ai/console/api-keys',
  },
  {
    kind: 'kimi_code',
    label: 'Kimi Code',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.kimi.com/coding/v1',
    defaultModelId: 'k3',
    requiresApiKey: true,
    websiteUrl: 'https://www.kimi.com/code',
    credentialUrl: 'https://www.kimi.com/code/console',
  },
  {
    kind: 'kilo',
    label: 'Kilo.ai',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.kilo.ai/api/gateway',
    defaultModelId: 'kilo-auto/free',
    requiresApiKey: true,
    websiteUrl: 'https://kilo.ai/',
    credentialUrl: 'https://app.kilo.ai',
  },
  {
    kind: 'minimax',
    label: 'MiniMax',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.minimax.io/v1',
    defaultModelId: 'MiniMax-M3',
    requiresApiKey: true,
    websiteUrl: 'https://www.minimax.io/',
    credentialUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key',
  },
  {
    kind: 'cerebras',
    label: 'Cerebras',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.cerebras.ai/v1',
    defaultModelId: 'gpt-oss-120b',
    requiresApiKey: true,
    websiteUrl: 'https://www.cerebras.ai/',
    credentialUrl: 'https://cloud.cerebras.ai',
  },
  {
    kind: 'sambanova',
    label: 'SambaNova',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.sambanova.ai/v1',
    defaultModelId: 'Meta-Llama-3.3-70B-Instruct',
    requiresApiKey: true,
    websiteUrl: 'https://sambanova.ai/',
    credentialUrl: 'https://cloud.sambanova.ai/apis',
  },
  {
    kind: 'fireworks',
    label: 'Fireworks AI',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.fireworks.ai/inference/v1',
    defaultModelId: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
    requiresApiKey: true,
    websiteUrl: 'https://fireworks.ai/',
    credentialUrl: 'https://fireworks.ai/account/api-keys',
  },
  {
    kind: 'novita',
    label: 'Novita AI',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.novita.ai/openai/v1',
    defaultModelId: 'deepseek/deepseek-v4-flash-0731',
    requiresApiKey: true,
    websiteUrl: 'https://novita.ai/',
    credentialUrl: 'https://novita.ai/settings/key-management',
  },
  {
    kind: 'cloudflare',
    label: 'Cloudflare Workers AI',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/v1',
    defaultModelId: '@cf/black-forest-labs/flux-1-schnell',
    requiresApiKey: true,
    requiresAccountId: true,
    accountLabel: 'Cloudflare Account ID',
    websiteUrl: 'https://www.cloudflare.com/developer-platform/products/workers-ai/',
    credentialUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    setupNote: '10,000 free Neurons/day. Power image generation with FLUX.1 Schnell and edge chat models.',
  },
  {
    kind: 'zai',
    label: 'Z.ai Coding Plan',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.z.ai/api/coding/paas/v4',
    defaultModelId: 'glm-5.2',
    requiresApiKey: true,
    websiteUrl: 'https://z.ai/',
    credentialUrl: 'https://z.ai/manage-apikey/apikey-list',
  },
  {
    kind: 'zai_api',
    label: 'Z.ai API',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.z.ai/api/paas/v4',
    defaultModelId: 'glm-4.7-flash',
    requiresApiKey: true,
    websiteUrl: 'https://z.ai/',
    credentialUrl: 'https://z.ai/manage-apikey/apikey-list',
  },
  {
    kind: 'tokenrouter',
    label: 'TokenRouter',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.tokenrouter.com/v1',
    defaultModelId: 'moonshotai/kimi-k3-free',
    requiresApiKey: true,
    websiteUrl: 'https://www.tokenrouter.com/',
    credentialUrl: 'https://www.tokenrouter.com/',
  },
  {
    kind: 'nararoute',
    label: 'NaraRoute',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://router.bynara.id/v1',
    defaultModelId: 'kimi-k3-free',
    requiresApiKey: true,
    websiteUrl: 'https://router.bynara.id/',
    credentialUrl: 'https://router.bynara.id/keys',
  },
  {
    kind: 'poolside',
    label: 'Poolside AI',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://inference.poolside.ai/v1',
    defaultModelId: 'poolside/laguna-s-2.1',
    requiresApiKey: true,
    websiteUrl: 'https://poolside.ai/',
    credentialUrl: 'https://platform.poolside.ai/',
  },
  {
    kind: 'llm7',
    label: 'LLM7.io',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.llm7.io/v1',
    defaultModelId: 'default',
    requiresApiKey: false,
    websiteUrl: 'https://llm7.io/',
    credentialUrl: 'https://dash.llm7.io/',
  },
  {
    kind: 'scaleway',
    label: 'Scaleway',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.scaleway.ai/v1',
    defaultModelId: 'deepseek/deepseek-v4-flash',
    requiresApiKey: true,
    websiteUrl: 'https://www.scaleway.com/',
    credentialUrl: 'https://console.scaleway.com/iam/api-keys',
  },
  {
    kind: 'lightning',
    label: 'Lightning AI',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://lightning.ai/api/v1',
    defaultModelId: 'lightning-ai/Qwen3.8-27B',
    requiresApiKey: true,
    websiteUrl: 'https://lightning.ai/',
    credentialUrl: 'https://lightning.ai/lightning-ai/model-apis/models',
  },
  {
    kind: 'experiential',
    label: 'Experiential Labs',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.experientiallabs.ai/v1',
    defaultModelId: 'union-alpha',
    requiresApiKey: true,
    websiteUrl: 'https://www.experientiallabs.ai/',
    credentialUrl: 'https://platform.experientiallabs.ai/settings/api-keys',
  },
  {
    kind: 'cheaperinference',
    label: 'Cheaper Inference',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.cheaperinference.com/v1',
    defaultModelId: 'gpt-5.4-mini',
    requiresApiKey: true,
    websiteUrl: 'https://cheaperinference.com/',
    credentialUrl: 'https://cheaperinference.com/signup',
  },
  {
    kind: 'orcarouter',
    label: 'OrcaRouter',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.orcarouter.ai/v1',
    defaultModelId: 'deepseek/deepseek-v4-flash-free',
    requiresApiKey: true,
    websiteUrl: 'https://www.orcarouter.ai/',
    credentialUrl: 'https://www.orcarouter.ai/console',
  },
  {
    kind: 'atlascloud',
    label: 'Atlas Cloud',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.atlascloud.ai/v1',
    defaultModelId: 'deepseek-ai/deepseek-v4-flash',
    requiresApiKey: true,
    websiteUrl: 'https://www.atlascloud.ai/',
    credentialUrl: 'https://console.atlascloud.ai/api-keys',
  },
  {
    kind: 'xkiro',
    label: 'xKiro',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.xkiro.com/v1',
    defaultModelId: 'qwen/qwen3.7-flash:free',
    requiresApiKey: true,
    websiteUrl: 'https://xkiro.com/',
    credentialUrl: 'https://xkiro.com/dashboard/api/keys',
  },
  {
    kind: 'opper',
    label: 'Opper',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.opper.ai/v3/compat',
    defaultModelId: 'claude-sonnet-4-6',
    requiresApiKey: true,
    websiteUrl: 'https://opper.ai/',
    credentialUrl: 'https://platform.opper.ai/',
  },
  {
    kind: 'ollama_cloud',
    label: 'Ollama Cloud',
    category: 'cloud',
    protocol: 'openai',
    defaultBaseUrl: 'https://ollama.com/v1',
    defaultModelId: 'qwen3-coder:480b',
    requiresApiKey: true,
    websiteUrl: 'https://ollama.com/',
    credentialUrl: 'https://ollama.com/settings/keys',
  },
  {
    kind: 'lmstudio',
    label: 'LM Studio',
    category: 'local',
    protocol: 'openai',
    defaultBaseUrl: 'http://localhost:1234/v1',
    defaultModelId: '',
    requiresApiKey: false,
    websiteUrl: 'https://lmstudio.ai/',
    localProbePath: '/models',
  },
  {
    kind: 'llamacpp',
    label: 'LLaMA.cpp',
    category: 'local',
    protocol: 'openai',
    defaultBaseUrl: 'http://localhost:8080/v1',
    defaultModelId: '',
    requiresApiKey: false,
    websiteUrl: 'https://github.com/ggml-org/llama.cpp',
    localProbePath: '/models',
  },
  {
    kind: 'ollama',
    label: 'Ollama',
    category: 'local',
    protocol: 'openai',
    defaultBaseUrl: 'http://localhost:11434',
    defaultModelId: '',
    requiresApiKey: false,
    websiteUrl: 'https://ollama.com/',
    localProbePath: '/api/tags',
  },
  {
    kind: 'antigravity',
    label: 'Antigravity Local Bridge',
    category: 'local',
    protocol: 'openai',
    defaultBaseUrl: 'http://127.0.0.1:11435/v1',
    defaultModelId: 'default',
    requiresApiKey: false,
    localProbePath: '/models',
  },
  {
    kind: 'custom',
    label: 'Custom OpenAI-Compatible',
    category: 'custom',
    protocol: 'openai',
    defaultBaseUrl: 'http://127.0.0.1:8080/v1',
    defaultModelId: '',
    requiresApiKey: false,
  },
] as const

export type ChatMode = 'chat' | 'agent' | 'autonomous' | 'full_access'
export type IntelligenceLevel = 'low' | 'medium' | 'high' | 'ultra'
export type QueueSendMode = 'after_completion' | 'instantly'
export type MessageRole = 'user' | 'assistant' | 'system' | 'tool'

export interface FallbackModelRef {
  providerId: string
  modelId: string
  apiKeyIndex?: number
}

export interface ProviderRecord {
  id: string
  name: string
  kind: ProviderKind
  baseUrl: string
  modelId: string
  accountId?: string
  region?: string
  enabled: boolean
  hasApiKey: boolean
  apiKeyCount?: number
  hasCustomHeaders: boolean
}

export interface ProviderInput {
  id?: string
  name: string
  kind: ProviderKind
  baseUrl: string
  modelId: string
  accountId?: string
  region?: string
  apiKey?: string
  apiKeys?: string[]
  customHeaders?: Record<string, string>
  keepModelIds?: string[]
  enabled: boolean
}

export interface ModelOption {
  id: string
  name: string
  providerId: string
  contextWindow?: number
  capabilities: {
    streaming?: boolean
    tools?: boolean
    reasoning?: boolean
    input?: string[]
    output?: string[]
  }
}

export interface ProviderInspection {
  models: ModelOption[]
  catalogError?: string
  chat?: { ok: boolean; message: string }
}

export interface ProviderSaveResult {
  provider: ProviderRecord
  models: ModelOption[]
  catalogError?: string
  warning?: string
}

export interface ProviderModelsUpdateResult {
  provider: ProviderRecord
  models: ModelOption[]
}

export interface ConversationSummary {
  id: string
  title: string
  updatedAt: string
  workspacePath?: string
  modelId?: string
  providerId?: string
  mode: ChatMode
  intelligence: IntelligenceLevel
  pinned?: boolean
  archived?: boolean
  expertId?: string
}

export interface Attachment {
  id?: string
  name: string
  path?: string
  mimeType: string
  size: number
}

export const ATTACHMENT_LIMITS = { files: 20, perImage: 5 * 1024 * 1024, imageBytes: 12 * 1024 * 1024 } as const
export function modelAcceptsImages(model?: ModelOption): boolean | undefined {
  const inputs = model?.capabilities.input
  return inputs?.length ? inputs.some(value => /^(image(s)?|vision|image\/.+)$/i.test(value)) : undefined
}

export type ChatFileAction = 'created' | 'edited' | 'deleted' | 'renamed'

export interface ChatToolStep {
  id: string
  name: string
  status: 'running' | 'awaiting_approval' | 'complete' | 'error'
  label: string
  detail?: string
  command?: string
  shell?: 'powershell' | 'cmd'
  cwd?: string
  sensitive?: boolean
  background?: boolean
  pid?: number
  urls?: string[]
  output?: string
  exitCode?: number | null
  durationMs?: number
  filePath?: string
  fileAction?: ChatFileAction
  addedLines?: number
  removedLines?: number
  addedWords?: number
  removedWords?: number
  folderCreated?: string
  lineRange?: string
}

export type ChatTimelineItem =
  | { id: string; kind: 'thinking'; text: string; done?: boolean }
  | { id: string; kind: 'tool'; stepId: string }
  | { id: string; kind: 'text'; text: string }

export interface ChatMessage {
  id: string
  conversationId: string
  role: MessageRole
  content: string
  thinking?: string
  steps?: ChatToolStep[]
  timeline?: ChatTimelineItem[]
  createdAt: string
  attachments?: Attachment[]
  status?: 'streaming' | 'complete' | 'error'
}

export interface InstructionSkill {
  id: string
  name: string
  description: string
  instructions: string
  enabled: boolean
  scope?: 'global' | 'workspace'
  workspacePath?: string
  sourceUrl?: string
}

export interface CreateConversationOptions {
  title?: string
  workspacePath?: string | null
}

export const SKILL_LIMITS = { count: 64, name: 100, description: 1024, instructions: 32_000, activeText: 64_000 } as const

export const MICROSOFT_PLUGINS = ['outlook-email', 'outlook-calendar', 'sharepoint', 'teams'] as const
export type MicrosoftPlugin = (typeof MICROSOFT_PLUGINS)[number]
export type PluginService = 'gmail' | 'meet' | 'cloudflare' | 'vercel' | MicrosoftPlugin
export function isMicrosoftPlugin(service: PluginService): service is MicrosoftPlugin {
  return MICROSOFT_PLUGINS.some(id => id === service)
}

export interface PluginAccount {
  id: string
  label: string
  service: PluginService
  enabled: boolean
}

export interface PluginConnectInput {
  label: string
  service: PluginService
  token?: string
  clientId?: string
  clientSecret?: string
  teamId?: string
  tenantId?: string
}

export interface McpServerConfig {
  id: string
  name: string
  transport: 'stdio' | 'http'
  auth?: 'browser' | 'bearer'
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  enabled: boolean
  sourceUrl?: string
  installedAt?: string
}

export interface McpToolInfo {
  serverId: string
  serverName: string
  name: string
  namespacedName: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface McpServerStatus {
  id: string
  name: string
  enabled: boolean
  status: 'disconnected' | 'connecting' | 'connected' | 'error'
  error?: string
  tools: McpToolInfo[]
}

export const MCP_LIMITS = { count: 32 } as const

export interface AppSettings {
  theme: 'dark' | 'light' | 'system'
  sendOnEnter?: boolean
  streamResponses?: boolean
  notifications?: boolean
  confirmDestructiveActions?: boolean
  queueMode?: QueueSendMode
  profileName?: string
  profileHandle?: string
  profileBio?: string
  profileColor?: string
  compactMode?: boolean
  fontSize?: 'small' | 'normal' | 'large'
  defaultMode?: ChatMode
  rememberContext?: boolean
  enabledSkills?: string[]
  customSkills?: InstructionSkill[]
  mcpServers?: McpServerConfig[]
  favoriteModels?: string[]
  workflows?: Array<{ id: string; name: string; prompt: string }>
  recentWorkspaces?: string[]
  defaultProviderId?: string
  defaultModelId?: string
  defaultIntelligence: IntelligenceLevel
  fallbackModels?: FallbackModelRef[]
  maxRetries?: number
  maxConcurrency?: number
  workspacePath?: string
  globalInstructions: string
  bridgeUrl: string
  autoCheckUpdates?: boolean
  browserNetworkTools?: boolean
  webSearch?: WebSearchSettings
  activeExpertId?: string
  customExperts?: ExpertProfile[]
  hitlPolicy?: 'autonomous' | 'supervised' | 'strict'
  collapseThinkingDefault?: boolean
  ttsVoice?: string
  ttsSpeed?: number
  sttModel?: string
}

export interface ExpertProfile {
  id: string
  name: string
  description: string
  category: 'general' | 'coding' | 'security' | 'research' | 'design' | 'automation' | 'custom'
  icon: string
  systemPrompt: string
  instructions?: string
  defaultTools: string[]
  preferredModelId?: string
  starterPrompts?: string[]
  isBuiltin?: boolean
}

export interface AgentMemoryItem {
  id: string
  key: string
  value: string
  category: 'preference' | 'fact' | 'project' | 'workflow'
  confidence?: number
  sourceConversationId?: string
  createdAt: string
  updatedAt: string
}

export interface TrajectoryEvent {
  id: string
  conversationId: string
  messageId: string
  stepSeq: number
  ts: number
  kind: 'user' | 'assistant' | 'tool_call' | 'tool_result' | 'thought' | 'hitl'
  label: string
  toolName?: string
  args?: Record<string, unknown>
  resultText?: string
  durationMs?: number
  ttftMs?: number
  tokensPrompt?: number
  tokensCompletion?: number
  tokensTotal?: number
  tokensPerSec?: number
  status?: 'ok' | 'error' | 'pending'
}

export interface TrajectoryMetrics {
  totalDurationMs: number
  ttftMs?: number
  tokensPrompt: number
  tokensCompletion: number
  tokensTotal: number
  tokensPerSec?: number
  toolCallsCount: number
  errorCount: number
}

export interface WebSearchSettings {
  enabled: boolean
  provider: 'duckduckgo' | 'tavily' | 'brave' | 'google' | 'serper'
  apiKey?: string
  googleCseId?: string
  maxResults?: number
}

export interface AskQuestionItem {
  id: string
  header?: string
  question: string
  options?: string[]
  multiSelect?: boolean
}

export interface ContextWindowBreakdown {
  usedTokens: number
  maxTokens: number
  usedPercent: number
  systemPromptTokens: number
  toolTokens: number
  skillsTokens: number
  conversationTokens: number
  activeDraftTokens: number
}

export const BUILTIN_EXPERTS: ExpertProfile[] = [
  {
    id: 'general-assistant',
    name: 'General Assistant',
    description: 'Versatile AI assistant for broad analysis, planning, content generation, and multi-step tasks.',
    category: 'general',
    icon: 'Sparkles',
    systemPrompt: 'You are Lumas General Assistant, an expert general-purpose agent equipped with extensive tools to research, plan, and execute tasks with exceptional clarity, precision, and diligence.',
    defaultTools: ['read_file', 'edit_file', 'write_file', 'run_command', 'web_search', 'remember'],
    starterPrompts: [
      'Summarize this workspace architecture and suggest high-impact improvements',
      'Plan and execute a comprehensive project audit',
      'Help me draft a clear, modular technical specification',
    ],
    isBuiltin: true,
  },
  {
    id: 'ai-coding-coach',
    name: 'AI Coding Coach',
    description: 'Senior full-stack software engineer & architect specialized in writing resilient, tested, modular code.',
    category: 'coding',
    icon: 'Code2',
    systemPrompt: 'You are Lumas AI Coding Coach, a world-class senior software engineer and system architect. You write ultra-clean, type-safe, modular code, implement robust error handling, avoid unnecessary dependencies, and write comprehensive regression tests.',
    defaultTools: ['read_file', 'edit_file', 'write_file', 'run_command', 'git_status', 'git_diff', 'web_search', 'remember'],
    starterPrompts: [
      'Refactor this module to improve testability and reduce coupling',
      'Diagnose and fix type errors and edge cases in this codebase',
      'Implement a clean, documented feature end-to-end with tests',
    ],
    isBuiltin: true,
  },
  {
    id: 'ai-safety-guardian',
    name: 'AI Safety & Reliability Guardian',
    description: 'Security & reliability auditor focused on regression prevention, credential leak protection, and fault tolerance.',
    category: 'security',
    icon: 'ShieldAlert',
    systemPrompt: 'You are Lumas AI Safety Guardian, an elite security auditor and reliability engineer. You inspect code for security vulnerabilities, path traversal, credential leakage, infinite loops, and concurrency races, ensuring production resilience.',
    defaultTools: ['read_file', 'run_command', 'git_diff', 'system_diagnostics', 'browser_network', 'remember'],
    starterPrompts: [
      'Audit this project for credential leaks and security vulnerabilities',
      'Check for race conditions and uncaught promise rejections',
      'Verify strict sandboxing and path traversal protections',
    ],
    isBuiltin: true,
  },
  {
    id: 'deep-researcher',
    name: 'Deep Researcher',
    description: 'Meticulous researcher that synthesizes web sources, documentation, and technical literature into structured reports.',
    category: 'research',
    icon: 'BookOpen',
    systemPrompt: 'You are Lumas Deep Researcher, an expert investigator and technical writer. You cross-reference documentation, query search engines, inspect network endpoints, verify claims against authoritative sources, and produce beautifully structured reports.',
    defaultTools: ['web_search', 'read_file', 'browser_navigate', 'browser_inspect', 'remember'],
    starterPrompts: [
      'Research best practices and architecture patterns for this technology',
      'Compare competing libraries and formulate a clear recommendation matrix',
      'Deep dive into the latest release notes and identify breaking changes',
    ],
    isBuiltin: true,
  },
  {
    id: 'ui-designer',
    name: 'UI/UX Visual Designer',
    description: 'Design systems engineer specializing in responsive layout, CSS micro-interactions, dark/light themes, and accessibility.',
    category: 'design',
    icon: 'Palette',
    systemPrompt: 'You are Lumas UI/UX Visual Designer, a creative frontend craftsman with an eye for typography, spacing, color harmony, and fluid micro-interactions. You craft gorgeous modern interfaces with accessible WCAG standards.',
    defaultTools: ['read_file', 'edit_file', 'write_file', 'browser_screenshot', 'browser_inspect', 'remember'],
    starterPrompts: [
      'Polish this UI layout with modern styling, crisp borders, and subtle animations',
      'Audit colors and contrast for dark and light mode accessibility',
      'Design a responsive, sleek dashboard component',
    ],
    isBuiltin: true,
  },
  {
    id: 'automation-specialist',
    name: 'Workflow & Automation Specialist',
    description: 'DevOps & automation engineer for background tasks, shell scripting, CI/CD pipelines, and scheduled automations.',
    category: 'automation',
    icon: 'Cpu',
    systemPrompt: 'You are Lumas Workflow & Automation Specialist, an expert in process orchestration, PowerShell/Bash scripting, process isolation, background tasks, and CI/CD pipelines. You build idempotent automations with rock-solid error recovery.',
    defaultTools: ['run_command', 'read_file', 'edit_file', 'write_file', 'system_diagnostics', 'remember'],
    starterPrompts: [
      'Create an automated build and test script with error recovery',
      'Optimize long-running background tasks to prevent hang and memory leak',
      'Set up a streamlined release pipeline with automatic artifact verification',
    ],
    isBuiltin: true,
  },
]

export interface AuditLogEntry {
  id: string
  actionType: string
  commandOrTarget: string
  sensitive: boolean
  approved: boolean
  exitCode: number | null
  createdAt: string
}

export const AGENT_SKILL_IDS = ['workspace', 'git', 'terminal', 'diagnostics', 'browser'] as const

export interface InitialData {
  conversations: ConversationSummary[]
  providers: ProviderRecord[]
  models: ModelOption[]
  settings: AppSettings
  activeConversationId?: string
  activeBackgroundTasks?: Array<{ conversationId: string; messageId: string; stepId: string }>
}

export interface InterruptedTask {
  conversationId: string
  userContent: string
  attachmentsJson: string | null
  savedAt: string
}

export interface BridgeStatus {
  ok: boolean
  url: string
  waitingForCodex: number
}

export interface BridgeMessage {
  id: string
  conversationId: string
  from: 'antigravity' | 'codex' | 'user'
  to: 'antigravity' | 'codex' | 'user'
  type: 'message' | 'task' | 'result' | 'status'
  content: string
  createdAt: string
}

export type UsageTimeRange = 'rolling_24h' | 'today' | '7d' | '30d' | 'all'

export interface UsageRecordItem {
  id: string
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
  createdAt: string
}

export interface UsageDailyBucket {
  date: string
  tokens: number
  requests: number
}

export interface UsageModelBreakdown {
  modelId: string
  providerName: string
  requests: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  avgLatencyMs: number
}

export interface UsageAndStatsSummary {
  range: UsageTimeRange
  sinceIso?: string
  currentHourTokens: number
  currentHourRequests: number
  rolling24hTokens: number
  rolling24hRequests: number
  last7dTokens: number
  last7dRequests: number
  lifetimeTokens: number
  lifetimePromptTokens: number
  lifetimeCompletionTokens: number
  lifetimeRequests: number
  lifetimeErrors: number
  authoritativeTokens: number
  estimatedTokens: number
  periodTokens: number
  periodPromptTokens: number
  periodCompletionTokens: number
  periodRequests: number
  periodErrors: number
  avgLatencyMs: number
  p95LatencyMs: number
  avgFirstTokenMs: number
  p95FirstTokenMs: number
  peakDayTokens: number
  peakDayDate?: string
  peakSessionTokens: number
  currentStreakDays: number
  longestStreakDays: number
  mostUsedModel?: string
  totalChats: number
  dailyActivity: UsageDailyBucket[]
  byModel: UsageModelBreakdown[]
  recentRecords: UsageRecordItem[]
}

export interface AboutDiagnosticsInfo {
  appVersion: string
  electronVersion: string
  nodeVersion: string
  chromeVersion: string
  platform: string
  arch: string
  startedAt: string
  dataDir: string
  providersCount: number
  enabledProvidersCount: number
  modelsCount: number
  conversationsCount: number
  totalToolCalls: number
  failedToolCalls: number
  avgToolDurationMs: number
  p95ToolDurationMs: number
  totalRequests: number
  failedRequests: number
  avgLatencyMs: number
  p95LatencyMs: number
  avgFirstTokenMs: number
  p95FirstTokenMs: number
  sinceIso?: string
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up_to_date'
  | 'not_published'
  | 'downloading'
  | 'ready'
  | 'rate_limited'
  | 'error'

export interface AppUpdateState {
  repo: string
  currentVersion: string
  status: UpdateStatus
  latestVersion?: string
  tagName?: string
  releaseName?: string
  releaseUrl?: string
  releaseNotes?: string
  assetName?: string
  assetSize?: number
  downloadedBytes?: number
  progressPercent?: number
  downloadedPath?: string
  lastCheckedAt?: string
  nextCheckAt?: string
  error?: string
}

export type ChatEvent =
  | { type: 'message'; message: ChatMessage }
  | { type: 'delta'; conversationId: string; messageId: string; blockId?: string; delta: string }
  | { type: 'thinking_delta'; conversationId: string; messageId: string; blockId: string; delta: string }
  | { type: 'tool_step'; conversationId: string; messageId: string; step: ChatToolStep }
  | {
      type: 'approval'
      requestId: string
      conversationId?: string
      messageId?: string
      stepId?: string
      command: string
      shell: 'powershell' | 'cmd'
      cwd: string
      sensitive: boolean
    }
  | { type: 'activity'; id: string; conversationId?: string; status: 'running' | 'complete' | 'error'; label: string; detail?: string }
  | {
      type: 'terminal'
      commandId: string
      conversationId?: string
      messageId?: string
      stepId?: string
      stream: 'stdout' | 'stderr'
      text: string
    }
  | { type: 'settings_updated'; settings: AppSettings }
  | { type: 'providers_updated'; providers: ProviderRecord[]; models: ModelOption[] }
  | { type: 'error'; conversationId: string; message: string }
  | { type: 'done'; conversationId: string }

export interface NetworkRequest {
  id: string
  /** The page URL this request was made from */
  pageUrl: string
  /** Navigation epoch in WorkspaceBrowser when captured */
  navEpoch?: number
  /** Full request URL */
  url: string
  method: string
  /** Request headers (key-value pairs) */
  requestHeaders: Record<string, string>
  /** Request body if captured (POST/PUT/PATCH, text only) */
  requestBody?: string
  /** HTTP status code, e.g. 200, 404 */
  status?: number
  /** Status text, e.g. "OK", "Not Found" */
  statusText?: string
  /** Response headers */
  responseHeaders?: Record<string, string>
  /** Response body preview (truncated to ~64 KB) */
  responseBody?: string
  /** Response MIME type if known */
  mimeType?: string
  /** Encoded response size in bytes if known */
  encodedDataLength?: number
  /** Inferred content type category */
  resourceType: 'document' | 'xhr' | 'fetch' | 'script' | 'stylesheet' | 'image' | 'font' | 'media' | 'websocket' | 'other'
  /** Request initiation timestamp (ms since epoch) */
  startedAt: number
  /** Duration in ms (undefined while in-flight) */
  durationMs?: number
  /** Whether the request is still in-flight */
  pending: boolean
  error?: string
}

export interface InspectedElementInfo {
  tagName: string
  id?: string
  classes: string[]
  selector: string
  attributes: Array<{ name: string; value: string }>
  text: string
  outerHTML: string
  rect: { x: number; y: number; width: number; height: number }
  styles?: Record<string, string>
}

export interface BrowserPageState {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  error?: string
  controlMode?: 'idle' | 'agent' | 'user'
  poppedOut?: boolean
  agentNote?: string
}

export type BrowserCommand = 'back' | 'forward' | 'reload' | 'stop'
export interface BrowserViewport {
  x: number
  y: number
  width: number
  height: number
}

export interface WorkspaceFilePreview {
  path: string
  resolvedPath: string
  content: string
  lineCount: number
  truncated?: boolean
}

export interface DesktopAPI {
  pluginListAccounts(): Promise<PluginAccount[]>
  openCodexPlugin(id: string, marketplace: string): Promise<void>
  pluginConnectAccount(input: PluginConnectInput): Promise<PluginAccount>
  pluginCancelConnect(): Promise<void>
  pluginSetAccountEnabled(id: string, enabled: boolean): Promise<void>
  pluginDisconnectAccount(id: string): Promise<void>
  pluginTestAccount(id: string): Promise<void>
  browserState(): Promise<BrowserPageState>
  browserViewport(bounds: BrowserViewport | null): Promise<void>
  browserNavigate(address: string): Promise<void>
  browserCommand(command: BrowserCommand): Promise<void>
  browserCapture(): Promise<Uint8Array>
  browserSetControl(mode: 'agent' | 'user'): Promise<BrowserPageState>
  browserSetPopout(open: boolean): Promise<BrowserPageState>
  onBrowserState(callback: (state: BrowserPageState) => void): () => void
  onBrowserAddressFocus(callback: () => void): () => void
  browserNetGetRequests(scope?: 'current' | 'all'): Promise<NetworkRequest[]>
  browserNetClear(): Promise<void>
  browserNetGetBody(requestId: string, direction: 'request' | 'response'): Promise<string>
  browserNetSave(format?: 'json' | 'har'): Promise<{ saved: boolean; path?: string; count?: number }>
  browserNetGetAutoSavePath?(): Promise<string | undefined>
  browserNetReplay(requestId: string): Promise<{ status: number; statusText: string; headers: Record<string, string>; body: string; durationMs: number; error?: string }>
  browserSetElementPicker(active: boolean): Promise<void>
  onBrowserNetRequest(callback: (req: NetworkRequest) => void): () => void
  onBrowserNetAutoSaved?(callback: (info: { path: string; count: number }) => void): () => void
  onBrowserElementPicked(callback: (el: InspectedElementInfo) => void): () => void
  getInitialData(): Promise<InitialData>
  getMessages(conversationId: string): Promise<ChatMessage[]>
  getMessagesPage(conversationId: string, beforeId?: string): Promise<{ messages: ChatMessage[]; hasMore: boolean }>
  createConversation(options?: CreateConversationOptions): Promise<ConversationSummary>
  selectConversation(conversationId: string): Promise<void>
  renameConversation(conversationId: string, title: string): Promise<void>
  deleteConversation(conversationId: string): Promise<void>
  archiveConversation(conversationId: string, archived: boolean): Promise<void>
  clearConversations(): Promise<void>
  saveConversationSettings(conversationId: string, settings: { providerId: string; modelId: string; mode: ChatMode; intelligence: IntelligenceLevel; expertId?: string }): Promise<void>
  sendMessage(input: { conversationId: string; content: string; providerId: string; modelId: string; mode: ChatMode; intelligence: IntelligenceLevel; attachments: Attachment[] }): Promise<void>
  cancelGeneration(conversationId: string): Promise<void>
  stopBackgroundCommand(pid: number): Promise<boolean>
  getBackgroundTasks(): Promise<Array<{
    pid: number
    conversationId: string
    messageId: string
    command: string
    shell: string | null
    cwd: string | null
    startedAt: string
    status: string
  }>>
  clearBackgroundTask(pid: number): Promise<{ ok: boolean }>
  respondToApproval(requestId: string, approved: boolean, editedCommand?: string): Promise<void>
  saveProvider(input: ProviderInput): Promise<ProviderSaveResult>
  inspectProvider(input: ProviderInput, testChat?: boolean): Promise<ProviderInspection>
  deleteProvider(providerId: string): Promise<void>
  deleteProviderModel(providerId: string, modelId: string): Promise<ProviderModelsUpdateResult>
  setProviderModels(providerId: string, modelIds: string[]): Promise<ProviderModelsUpdateResult>
  testProvider(providerId: string): Promise<{ ok: boolean; message: string }>
  discoverModels(providerId: string): Promise<ModelOption[]>
  detectLocalProviders?: () => Promise<ProviderRecord[]>
  pickAttachments(imagesOnly?: boolean): Promise<Attachment[]>
  importImage(name: string, bytes: Uint8Array): Promise<Attachment>
  getAttachmentImage(id: string): Promise<Uint8Array | null>
  readWorkspaceFile(filePath: string, conversationId?: string): Promise<WorkspaceFilePreview>
  installSkillFromUrl(url: string): Promise<{ skill: InstructionSkill; mcpServer?: McpServerConfig; settings: AppSettings }>
  mcpListStatus(): Promise<McpServerStatus[]>
  mcpRefreshServer(serverId: string): Promise<McpServerStatus>
  mcpTestServer(config: McpServerConfig): Promise<McpServerStatus>
  mcpSignIn(id: string): Promise<McpServerStatus>
  mcpCancelSignIn(id: string): Promise<void>
  getInterruptedTask(conversationId: string): Promise<InterruptedTask | null>
  clearInterruptedTask(conversationId: string): Promise<void>
  chooseWorkspace(): Promise<string | undefined>
  switchRecentWorkspace(path: string): Promise<AppSettings>
  clearWorkspace(): Promise<AppSettings>
  getUsageStats(range?: UsageTimeRange): Promise<UsageAndStatsSummary>
  clearUsageStats(): Promise<void>
  getAboutDiagnostics(): Promise<AboutDiagnosticsInfo>
  getAuditLog(): Promise<AuditLogEntry[]>
  saveSettings(settings: Partial<AppSettings>): Promise<AppSettings>
  getBridgeStatus(): Promise<BridgeStatus>
  getBridgeMessages(after?: string): Promise<BridgeMessage[]>
  sendBridgeMessage(input: { to: 'antigravity' | 'codex'; type: BridgeMessage['type']; content: string; conversationId?: string }): Promise<BridgeMessage>
  onChatEvent(callback: (event: ChatEvent) => void): () => void
  getUpdateState(): Promise<AppUpdateState>
  checkForUpdates(manual?: boolean): Promise<AppUpdateState>
  downloadUpdate(): Promise<AppUpdateState>
  installDownloadedUpdate(): Promise<void>
  onUpdateState(callback: (state: AppUpdateState) => void): () => void
  getExperts(): Promise<ExpertProfile[]>
  saveExpert(expert: ExpertProfile): Promise<ExpertProfile[]>
  deleteExpert(expertId: string): Promise<ExpertProfile[]>
  getAgentMemories(query?: string): Promise<AgentMemoryItem[]>
  saveAgentMemory(item: { key: string; value: string; category?: AgentMemoryItem['category'] }): Promise<AgentMemoryItem>
  deleteAgentMemory(id: string): Promise<void>
  clearAgentMemories(): Promise<void>
  getTrajectoryEvents(conversationId: string, messageId?: string): Promise<TrajectoryEvent[]>
  clearTrajectory(conversationId: string): Promise<void>
  forkConversation(conversationId: string, fromMessageId?: string): Promise<ConversationSummary>
  pinConversation(conversationId: string, pinned: boolean): Promise<void>
  exportBackup(): Promise<{ json: string; filename: string }>
  restoreBackup(jsonContent: string): Promise<{ restoredConversations: number; restoredMemories: number; restoredSkills: number }>
  performWebSearch(query: string, provider?: string): Promise<Array<{ title: string; url: string; snippet: string }>>
  getContextWindowBreakdown(conversationId?: string): Promise<ContextWindowBreakdown>
  computerControl(input: { instruction: string }): Promise<{ ok: boolean; log?: string[] }>
  computerControlStop(): Promise<void>
  voiceTranscribe(pcm: Uint8Array, language: string): Promise<string>
  voiceAudio(text: string): Promise<VoiceAudio>
  voiceReply(request: VoiceReplyRequest): Promise<string>
  onVoiceDelta(callback: (id: string, text: string) => void): () => void
  onVoiceTimeline(callback: (event: VoiceTimelineEvent) => void): () => void
  onVoiceAction(callback: (id: string, action: VoiceAction) => void): () => void
  voiceApprove(requestId: string, approved: boolean): Promise<void>
  voiceInterrupt(): Promise<void>
  voiceStop(): Promise<void>
}

export interface VoiceLine { role: 'assistant' | 'user'; content: string }
export type VoiceTimelineEvent =
  | { type: 'message'; message: ChatMessage & {role: 'assistant'} }
  | Extract<ChatEvent, {type: 'delta' | 'tool_step' | 'terminal' | 'done'}>
export interface VoiceReplyRequest {
  id: string
  providerId: string
  modelId: string
  lines: VoiceLine[]
  mode: ChatMode
  intelligence: IntelligenceLevel
  conversationId?: string
  expertId?: string
  workspacePath?: string
}
export type VoiceAction =
  | { type: 'status'; label: string }
  | { type: 'followup'; text: string }
  | { type: 'approval'; requestId: string; command: string; cwd: string; shell: string; background?: boolean }
  | { type: 'approval_closed'; requestId: string }
export interface VoiceAudio { audio: string; marks: Array<{ ms: number; end: number }>; voice: string }
