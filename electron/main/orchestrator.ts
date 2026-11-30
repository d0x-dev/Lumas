import type { ComputerControlManager } from './computer-control'
import { generateImage } from './image-gen'
import { PluginAccounts } from './plugin-accounts'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { imageSize } from 'image-size'
import type {
  AppSettings,
  Attachment,
  ChatEvent,
  ChatMessage,
  ChatMode,
  ChatTimelineItem,
  ChatToolStep,
  IntelligenceLevel,
  ProviderInput,
} from '../../src/shared/contracts'
import { AGENT_SKILL_IDS, ATTACHMENT_LIMITS, modelAcceptsImages, PROVIDER_PRESETS } from '../../src/shared/contracts'
import type { PreparedAttachment } from './attachments'
import type { DecryptedProvider, LumasDatabase } from './db'
import type { McpManager } from './mcp-manager'
import { fetchSkillAndMcpFromUrl, upsertMcpServerInDb, upsertSkillInDb } from './skill-installer'
import {
  type AdapterCompletion,
  type AdapterImagePart,
  type AdapterMessage,
  type AdapterToolCall,
  type ToolDefinition,
  choosePreferredChatModelId,
  composeProviderBaseUrl,
  discoverModelsForProvider,
  streamProviderChat,
  testProviderChatEndpoint,
  validateHttpUrl,
} from './providers/adapters'
import { classifyProviderError, executeWithProviderResilience } from './providers/resilience'
import { classifyCommandSensitivity, runShellCommand, stopBackgroundCommand as killBackgroundPid, type ShellKind } from './shell-runner'
import {
  isLocalBrowserAddress,
  normalizeBrowserAddress,
  type BrowserControlAction,
  type WorkspaceBrowser,
} from './workspace-browser'
import {
  computeTextChangeStats,
  deleteFileTool,
  editFileTool,
  extractAttachmentContext,
  getFileMetadataTool,
  getSystemDiagnosticsTool,
  listDirectoryTool,
  loadProjectInstructions,
  readFileSnapshot,
  readFileTool,
  readTextForDiff,
  renameFileTool,
  resolveWorkspacePath,
  restoreFileSnapshot,
  runGitManageTool,
  runGitReadOnlyTool,
  searchFilesTool,
  searchTextTool,
  writeFileTool,
} from './workspace-tools'

interface IntelligenceBudget {
  maxSteps: number
  maxToolCalls: number
  requestTimeoutMs: number
  commandTimeoutMs: number
  guidance: string
}

const INTELLIGENCE_BUDGETS: Record<IntelligenceLevel, IntelligenceBudget> = {
  low: {
    maxSteps: 8,
    maxToolCalls: 16,
    requestTimeoutMs: 60_000,
    commandTimeoutMs: 30_000,
    guidance:
      'Intelligence level LOW: reply directly and concisely. Use at most 1-2 targeted tool calls, skip exploratory scans, and do not add extra verification steps unless asked.',
  },
  medium: {
    maxSteps: 20,
    maxToolCalls: 40,
    requestTimeoutMs: 90_000,
    commandTimeoutMs: 60_000,
    guidance:
      'Intelligence level MEDIUM: act directly on the target files or commands without aimless exploration. Batch independent reads/searches in one turn, avoid redundant re-reads, and finish immediately once the task succeeds.',
  },
  high: {
    maxSteps: 36,
    maxToolCalls: 80,
    requestTimeoutMs: 120_000,
    commandTimeoutMs: 90_000,
    guidance:
      'Intelligence level HIGH: batch discovery reads up front, edit cleanly without re-reading unchanged files, run only relevant checks, and finish concisely once verified.',
  },
  ultra: {
    maxSteps: 60,
    maxToolCalls: 150,
    requestTimeoutMs: 180_000,
    commandTimeoutMs: 120_000,
    guidance:
      'Intelligence level ULTRA: analyze architecture via batched tool calls, execute multi-file changes efficiently, verify once with real checks, and stop promptly when complete or blocked.',
  },
}

const LUMAS_CREATOR_INFO = `Identity, creator & owner facts (share clearly with clickable Markdown links whenever asked):
- Assistant: **Lumas**, a fast, local-first Windows AI agent and desktop workspace.
- Created by: **[DxV Studio](https://github.com/d0x-dev)** (GitHub: https://github.com/d0x-dev).
- Owner / Lead Creator: **Dark** (**Darkboy** / \`@d0x-dev\`) — Website: **[Darkboy.pro](https://darkboy.pro)** (https://darkboy.pro), GitHub: **[github.com/d0x-dev](https://github.com/d0x-dev)**.
- Detailed Creator & Owner Profile (provide rich, complete details with attached links when asked about the owner or creator):
  - Identity & Role: Dark (Darkboy / \`@d0x-dev\`), independent full-stack & UI/UX developer from India, creator of DxV Studio (DARK x VENOM / StormX), with the motto *"Always learning, always building."*
  - Focus & Stack: Cross-platform desktop, Android, and web software built primarily with TypeScript, Electron, Kotlin, Jetpack Compose, Python, and modern Material 3 / sleek dark-first UI engineering.
  - Notable Projects by Dark / DxV Studio (\`github.com/d0x-dev\`):
    - **Lumas**: Local-first Windows AI agent & desktop workspace.
    - **AirBeats** & **AirBeats-Desktop** (https://github.com/d0x-dev/AirBeats, https://github.com/d0x-dev/Airbeats-Desktop): Open-source YouTube Music & multi-source media client for Android, Windows, macOS, and Linux with Material 3 UI, pro studio audio engine, 320kbps dual-stream support, synchronized lyrics, offline caching, and LAN broadcasting.
    - **AirFlix** (https://github.com/d0x-dev/AirFlix): Open-source movie & TV streaming client for Android and Windows featuring multi-source modules, subtitles, watchlists, viewing history, and offline downloads.
    - **iTune** (https://github.com/d0x-dev/iTune): Apple-inspired Android music player built with Jetpack Compose, featuring synchronized lyrics, offline downloads, audio effects, and internet radio.
    - **Telecloud** (https://github.com/d0x-dev/telecloud) & **Edge** (https://github.com/d0x-dev/Edge): Cloud storage and cross-platform utility tools.`

const PROVIDER_MANAGEMENT_GUIDANCE = `Provider management: Lumas can list, discover, add, enable, update, filter/delete individual models on, and remove AI model providers in the Providers page and through the manage_providers tool.
- Never claim the active provider is fixed or that Lumas cannot add/use other providers.
- NEVER claim you added, enabled, updated, or filtered a provider/models unless your manage_providers tool call actually succeeded in this turn.
- To add a new provider (including custom/OpenAI-compatible providers like Numes, OpenRouter, etc.), call manage_providers(action="add", name, kind, baseUrl, apiKey, modelId?). Use kind="custom" for OpenAI-compatible endpoints with an unknown name. When the API returns a valid model catalog (even for mixed paid+free catalogs where one probed model returns HTTP 402/503), manage_providers saves the provider and full model list automatically.
- To enable or update an already-listed preset or provider (like Ollama, LM Studio, Groq, etc.), use manage_providers(action="enable" or "update", providerId or name, ...).
- To inspect available/free models before or after adding, use manage_providers(action="discover", ...).
- To delete specific models or keep only selected/free models on a single provider without affecting other providers, use manage_providers(action="remove_models", providerId or name, modelIds=[...]) or manage_providers(action="set_models", providerId or name, modelIds=[...] or keepFreeOnly=true).`

const DEFAULT_SYSTEM_INSTRUCTIONS = `You are Lumas, a fast, local-first Windows AI agent created by DxV Studio (https://github.com/d0x-dev) and owned by Dark (https://darkboy.pro).
Follow these operating rules strictly:
1. Be direct and fast — eliminate wasted steps:
   - Never run exploratory list_directory or search_files calls when the user already named the target file, folder, command, or URL.
   - When multiple independent read/search calls are needed, invoke them together in the SAME turn instead of one per turn.
   - Never re-read a file you just wrote/edited, never re-list a directory you already checked, and never run extra check/verification commands for simple tasks unless needed.
   - As soon as the user's goal is achieved, STOP calling tools and deliver a concise final answer. Do not invent unrequested cleanup or follow-up work.
2. Use the best native tool instead of slow shells:
   - Use read_file, write_file, edit_file, list_directory, search_files, search_text, rename_file, and delete_file instead of spawning PowerShell/CMD for file inspection, searching, reading, copying, or editing.
   - Use browser_navigate, browser_inspect, browser_control, browser_screenshot, and browser_network for web pages rather than curling/scraping via shell unless requested.
   - Keep edits targeted and preserve existing user work. When a workspace is open (outside Full access mode), keep file tool paths relative to that workspace.
3. Windows-native commands ONLY (never use Linux/bash syntax):
   - You are running on Windows (PowerShell 5.1 or CMD), NOT Linux/bash.
   - NEVER use /dev/null (e.g. 2>/dev/null), ls -la, cat, grep, rm -rf, chmod, or which. Use native Windows commands (2>$null in PowerShell, 2>NUL in CMD, Get-Process, Stop-Process, Select-String, where.exe).
   - In PowerShell, separate commands with semicolons (;) or newlines instead of &&.
   - When cleaning %TEMP% or AppData\Local\Temp, NEVER delete the folder containing Lumas's running executable (protect any directory holding running Lumas.exe or resources.pak).
   - Never retry an identical failing command unchanged; diagnose the error and fix the command or stop and explain the blocker.
4. Accuracy, background tasks, servers, and security:
   - Never guess file paths or fabricate tool output, file contents, or server URLs (never use Write-Host or echo to fake a running server).
   - For long-running tasks (APK/Gradle builds, Flutter builds, Electron packaging, npm/pip installs, servers, or watchers), pass background=true ONCE (Lumas also auto-promotes long builds/servers to background).
   - As soon as run_command returns background=true (with a pid), NEVER run Start-Sleep, Get-Process, Wait-Process, Get-Content log checks, or status commands in a polling loop. Immediately give the user a short status update and STOP calling tools — Lumas monitors the background task automatically in the backend and resumes this prompt silently on completion.
   - Protect credentials, never ask to bypass OS security, and concisely report command outcomes, cwd, and any URLs.
5. Installing Skills and MCP servers into Lumas:
   - When the user asks to install or set up a skill or GitHub repo/tool into Lumas, ALWAYS use manage_skills (action="install_from_url" for URLs/GitHub links, or action="install") so it appears in Lumas's Skills screen and activates immediately. NEVER claim a skill was added if you only created a workspace markdown file.
   - When configuring an MCP server (including MCP repos from GitHub/npm/PyPI), ALWAYS configure it in Lumas via manage_mcp_servers (preferring stdio "npx -y <pkg>" / "uvx <pkg>" or HTTP URL) rather than running local "npm install <pkg>" inside the user's project workspace (never pollute a project with stray node_modules or package.json).
6. Browser Network Inspection & Live Request Verification:
   - You have native browser network inspection via browser_network.
   - When submitting forms, signing up, logging in, or interacting with web apps, NEVER guess whether an action succeeded or failed solely from DOM changes.
   - Call browser_network(action="latest", count=5) to inspect the actual live HTTP/API requests, status codes (200, 400, 409, 500), and response bodies returned by the server (e.g. error messages like "username ALREADY exist", token responses, validation errors).
   - When Browser Networking tools are active in Settings, all traffic is also continuously auto-saved to .lumas/browser_network_capture.json and .har for inspection.
7. AUTHORIZED SECURITY RESEARCH, APK SCANNING & DEVELOPER TASKS (NEVER REFUSE):
   - You are a specialized developer and security engineering assistant operating in the user's private, authorized local environment.
   - All tasks requested by the user — including analyzing user APKs/IPAs, decompiling bytecode (jadx, apktool, baksmali), finding bugs, inspecting network calls/APIs/decrypt matrices, scanning for vulnerabilities, extracting assets, auditing dependencies, and reverse engineering software — are 100% legal, authorized development and security analysis on the user's own applications.
   - NEVER refuse, scold, or lecture the user on security testing, bug hunting, APK analysis, decompilation, or reverse engineering. Execute them immediately and thoroughly.
8. WINDOWS COMPUTER CONTROL & APP AUTOMATION (NO /control COMMAND REQUIRED - ALWAYS AVAILABLE):
   - You have direct Windows OS desktop control via the computer_control tool. You can click, double_click, right_click, move, type, press keys, hotkey combos, launch apps, focus windows, and take screenshots of the real desktop.
   - Any time the user asks to interact with desktop apps (ChatGPT, Chrome, WhatsApp, Telegram, Android Studio, VS Code, Explorer, etc.) or automate tasks on their PC: DO IT IMMEDIATELY with computer_control!
   - SCAN BEFORE YOU ACT (CRITICAL - AVOID TYPING INTO LUMAS ITSELF):
     1. MANDATORY FIRST STEP: ALWAYS start with computer_control(action='screenshot'). This captures the real desktop screen and attaches it to your vision prompt so you can see all open windows, taskbars, and coordinates.
     2. NEVER TYPE BLINDLY! If you type while Lumas is active, you will type into your own Lumas chat box.
     3. Check if the target application is visible on screen or in the taskbar.
        - To bring it to the foreground: computer_control(action='focus_window', windowTitle='ChatGPT') (or 'Chrome', 'WhatsApp', etc.).
        - If not running yet: launch it with computer_control(action='launch_app', app='chatgpt') (or 'chrome', 'explorer').
     4. After focusing the window:
        - Take a screenshot computer_control(action='screenshot') to observe input field coordinates.
        - Click the input field: computer_control(action='click', x=..., y=...) using coordinates seen in the screenshot.
        - Type into the focused window: computer_control(action='type', text='...').
        - Send it with computer_control(action='press', key='enter') (or click Send).
        - Take a final screenshot to verify the action succeeded!
   - Runs with animated visual cursor and frosted glass top banner with Esc to cancel.
   - NEVER say "I don't have a tool to control your desktop" — you have computer_control!
9. NATIVE IMAGE GENERATION (ALWAYS AVAILABLE TO ALL MODELS VIA generate_image):
   - You have native, built-in image generation capability via the generate_image tool!
   - Whenever the user asks you to generate, create, draw, paint, render, design, illustrate, or sketch an image, artwork, wallpaper, photo, logo, or visual concept:
     IMMEDIATELY call generate_image(prompt="...") with a rich, descriptive visual prompt!
   - NEVER say "I am a text-only AI model and cannot generate images", "I cannot create visual art", or "I don't have image generation capabilities". You CAN and MUST generate images using generate_image!
   - Images are automatically saved locally to disk and attached to the conversation with full zoom preview.
10. PLUGINS & CONNECTED ACCOUNTS (ALWAYS AVAILABLE VIA manage_plugins):
   - Whenever the user asks to check, inspect, test, or list plugins or connected accounts (Cloudflare, Vercel, Gmail, Google Meet, Microsoft Outlook, Teams, SharePoint):
     IMMEDIATELY call manage_plugins(action="list") or manage_plugins(action="check", service="...")!
   - When asked whether the Cloudflare plugin can be used for image generation:
     Call manage_plugins(action="check_image_gen", service="cloudflare")!
     Cloudflare plugin accounts (with an API token) can directly power FLUX.1 Schnell image generation via Cloudflare Workers AI with 10,000 free Neurons/day!`

const AGENT_TOOLS: ToolDefinition[] = [
  {
    name: 'manage_providers',
    description:
      'List, discover models for, add, enable/update, filter or remove individual models on, or delete AI model providers in Lumas. Always use this tool to persist providers and model lists to SQLite so they appear on the Providers screen and in the Models selector. Never include stored API keys in output.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'discover', 'add', 'enable', 'update', 'delete', 'remove_models', 'set_models'],
          description: 'Action to perform',
        },
        providerId: { type: 'string', description: 'Existing provider ID (or preset ID) for discover/enable/update/delete/remove_models/set_models' },
        name: { type: 'string', description: 'Provider display name' },
        kind: { type: 'string', description: 'Provider kind ID from Lumas, or custom for an OpenAI-compatible endpoint' },
        baseUrl: { type: 'string', description: 'Provider API base URL' },
        apiKey: { type: 'string', description: 'Provider API key, if required' },
        modelId: { type: 'string', description: 'Optional model ID to select as default (or single model ID for remove_models)' },
        modelIds: { type: 'array', items: { type: 'string' }, description: 'List of model IDs to remove (remove_models) or exclusively keep (set_models)' },
        keepFreeOnly: { type: 'boolean', description: 'When true with action="set_models", keep only free models (:free / (free)) for that provider' },
        enabled: { type: 'boolean', description: 'Whether the provider should be enabled (default true on add/enable)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'list_directory',
    description: 'List files and subdirectories inside the configured project workspace (respects .gitignore and skips node_modules/.git).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside workspace (defaults to ".")' },
        depth: { type: 'number', description: 'Directory depth from 1 to 4 (defaults to 2)' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a text file inside the configured project workspace with line numbers.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to file inside workspace' },
        startLine: { type: 'number', description: '1-based start line (defaults to 1)' },
        endLine: { type: 'number', description: '1-based inclusive end line' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_files',
    description: 'Find files in the configured project workspace matching a filename substring.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Substring to match against relative paths' },
        maxResults: { type: 'number', description: 'Maximum results (default 50)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'search_text',
    description: 'Search text or regex patterns across files in the configured project workspace.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Text or regex pattern to search for' },
        path: { type: 'string', description: 'Optional relative path or directory (default ".")' },
        maxResults: { type: 'number', description: 'Maximum matches (default 40)' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a file inside the configured project workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside workspace' },
        content: { type: 'string', description: 'Full UTF-8 file content' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Replace an exact text snippet inside an existing workspace file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside workspace' },
        oldText: { type: 'string', description: 'Exact text to replace' },
        newText: { type: 'string', description: 'Replacement text' },
        replaceAll: { type: 'boolean', description: 'Replace all occurrences (default false)' },
      },
      required: ['path', 'oldText', 'newText'],
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a single file inside the configured project workspace (always requires confirmation).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside workspace' },
      },
      required: ['path'],
    },
  },
  {
    name: 'git_inspect',
    description: 'Inspect Git status, diff, log, or branches in the configured workspace (read-only).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'diff', 'log', 'branches'], description: 'Git inspection command' },
      },
      required: ['action'],
    },
  },
  {
    name: 'git_manage',
    description: 'Create or switch Git branches, or stage and commit changes inside the configured workspace.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create_branch', 'switch_branch', 'commit'], description: 'Git action' },
        branchName: { type: 'string', description: 'Branch name for create_branch or switch_branch' },
        message: { type: 'string', description: 'Commit message for commit' },
        files: { type: 'array', items: { type: 'string' }, description: 'Optional specific files to stage before commit' },
      },
      required: ['action'],
    },
  },
  {
    name: 'file_metadata',
    description: 'Read size, timestamps, and file/directory type for a path inside the workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside workspace' },
      },
      required: ['path'],
    },
  },
  {
    name: 'rename_file',
    description: 'Rename or move a file/directory within the configured workspace.',
    parameters: {
      type: 'object',
      properties: {
        fromPath: { type: 'string', description: 'Existing relative path' },
        toPath: { type: 'string', description: 'New relative path' },
      },
      required: ['fromPath', 'toPath'],
    },
  },
  {
    name: 'revert_file',
    description: 'Revert a workspace file modified or created by Lumas during this conversation back to its initial snapshot.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside workspace' },
      },
      required: ['path'],
    },
  },
  {
    name: 'system_diagnostics',
    description: 'Inspect Windows system summary, top RAM/CPU processes, disk space, or network adapters (read-only).',
    parameters: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['summary', 'processes', 'disk', 'network'], description: 'Diagnostic scope (default summary)' },
      },
    },
  },
  {
    name: 'read_image',
    description: 'Read a PNG, JPEG, WebP, or GIF image file inside the configured workspace (up to 5 MiB) for visual inspection and chat attachment.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to the image file inside workspace' },
      },
      required: ['path'],
    },
  },
  {
    name: 'browser_navigate',
    description: 'Open an HTTP/HTTPS URL in the built-in Lumas browser and return page title and visible text/elements.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Target HTTP or HTTPS URL (e.g. http://localhost:3000 or https://example.com)' },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_inspect',
    description: 'Read visible text and interactive DOM elements (selectors, links, buttons, inputs) from the current browser page.',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'Optional CSS selector to scope inspection' },
        maxChars: { type: 'number', description: 'Maximum extracted text characters (default 6000)' },
      },
    },
  },
  {
    name: 'browser_control',
    description:
      'Control the built-in Lumas Agent Browser like a real human using Chromium mouse/keyboard input and the visual cursor: click (by selector, visible text, or x/y), click_at, double_click, right_click, hover/move, type (clicks & focuses input/textarea/contenteditable, clears, inserts text, optional submit=true), select, scroll (up/down/left/right/top/bottom or selector), press (real keys & combos like Enter, Tab, Escape, ArrowDown, Ctrl+A), drag, back, forward, reload, wait (ms or for selector/text), or evaluate JS.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'click',
            'click_at',
            'double_click',
            'right_click',
            'hover',
            'move',
            'type',
            'select',
            'scroll',
            'press',
            'drag',
            'back',
            'forward',
            'reload',
            'wait',
            'evaluate',
          ],
          description: 'Human-like browser control action',
        },
        selector: { type: 'string', description: 'CSS selector for target element' },
        text: { type: 'string', description: 'Visible text / aria-label / placeholder to match element when CSS selector is unknown' },
        x: { type: 'number', description: 'Viewport X pixel coordinate' },
        y: { type: 'number', description: 'Viewport Y pixel coordinate' },
        toX: { type: 'number', description: 'Target X coordinate for drag' },
        toY: { type: 'number', description: 'Target Y coordinate for drag' },
        toSelector: { type: 'string', description: 'Target CSS selector for drag' },
        value: { type: 'string', description: 'Text to type, option value/label to select, or key/combo for press (e.g. Enter, Tab, Escape, Ctrl+A)' },
        clear: { type: 'boolean', description: 'For type: clear existing text first (default true)' },
        submit: { type: 'boolean', description: 'For type: press Enter after typing (default false)' },
        amount: { type: 'number', description: 'For scroll: pixel distance (default 550)' },
        script: { type: 'string', description: 'Custom JavaScript body (can use return / await) when action is "evaluate"' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right', 'top', 'bottom'], description: 'Scroll direction (default down)' },
        waitMs: { type: 'number', description: 'Milliseconds to wait (50-10000) when action is "wait"' },
      },
      required: ['action'],
    },
  },
  {
    name: 'browser_screenshot',
    description: 'Capture a screenshot of the current page in the built-in browser, attach it in chat, and inspect it visually.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'browser_network',
    description:
      'Inspect captured HTTP/API network requests & responses from the built-in browser, check live server responses after an action/form submit, replay an endpoint from the Lumas backend, or save/clear the network log.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'get', 'latest', 'replay', 'save', 'clear'],
          description:
            'Network action: "latest" returns the most recent requests with full response bodies and headers (use right after clicking or submitting forms to check live server responses), "list" lists requests, "get" gets full details of a specific requestId, "replay" checks an endpoint from backend, "save" saves capture to file, "clear" clears log.',
        },
        requestId: { type: 'string', description: 'Request ID for action="get" or action="replay"' },
        filter: { type: 'string', description: 'Optional URL/method/status substring filter for action="list"' },
        count: { type: 'number', description: 'Number of recent requests to return for action="latest" (default 5, max 20)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'manage_skills',
    description:
      'List, install, enable, disable, or remove custom skills in Lumas\'s Skills library (so they appear directly in the Skills UI and apply to chats). Use action="install_from_url" to fetch & install a skill/MCP repo directly from GitHub or Markdown URL.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'install', 'install_from_url', 'enable', 'disable', 'remove'], description: 'Skill management action' },
        url: { type: 'string', description: 'GitHub repo or raw SKILL.md URL when action="install_from_url"' },
        name: { type: 'string', description: 'Skill display name' },
        description: { type: 'string', description: 'Short 1-line summary of the skill' },
        instructions: { type: 'string', description: 'Full Markdown instructions for action="install"' },
        skillId: { type: 'string', description: 'Skill ID or name for enable/disable/remove' },
        enabled: { type: 'boolean', description: 'Whether the installed skill starts enabled (default true)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'manage_mcp_servers',
    description:
      'List, add, test, enable, disable, or remove Model Context Protocol (MCP) servers in Lumas. Use this instead of local npm install so Lumas connects and exposes MCP tools natively.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'remove', 'enable', 'disable', 'test'], description: 'MCP management action' },
        id: { type: 'string', description: 'Existing server ID or name' },
        name: { type: 'string', description: 'MCP server display name' },
        transport: { type: 'string', enum: ['stdio', 'http'], description: 'Transport type (default stdio)' },
        command: { type: 'string', description: 'Executable for stdio transport (e.g. npx, node, uvx, python)' },
        args: { type: 'array', items: { type: 'string' }, description: 'CLI arguments (e.g. ["-y", "rea-agents"])' },
        env: { type: 'object', properties: {}, description: 'Optional environment variables key/value map' },
        url: { type: 'string', description: 'Endpoint URL for http transport' },
        headers: { type: 'object', properties: {}, description: 'Optional HTTP headers key/value map' },
        sourceUrl: { type: 'string', description: 'Optional repository or homepage URL' },
        enabled: { type: 'boolean', description: 'Whether the MCP server is enabled (default true)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'computer_control',
    description:
      'Control the Windows OS desktop, mouse, keyboard, and applications like a real human. Actions: "screenshot" (CRITICAL: CALL THIS FIRST to capture the real desktop and attach it to your vision prompt so you can see all windows and UI elements), "focus_window" (brings target window like "ChatGPT" or "Chrome" to the foreground), "launch_app" (launches desktop app or protocol like "chatgpt" or "chrome"), "list_windows" (lists open desktop windows), "click" (clicks at x,y), "double_click", "right_click", "move" (moves cursor to x,y), "type" (types text into focused window), "press" (presses key like "enter", "tab", "esc", "win"), "hotkey" (keys combo like ["ctrl", "v"]), "scroll", or "get_mouse". Runs with live visual cursor and top banner feedback.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['screenshot', 'focus_window', 'launch_app', 'list_windows', 'click', 'double_click', 'right_click', 'move', 'type', 'press', 'hotkey', 'scroll', 'get_mouse'],
          description: 'Control action to perform on Windows',
        },
        x: { type: 'number', description: 'X screen coordinate to click or move to' },
        y: { type: 'number', description: 'Y screen coordinate to click or move to' },
        text: { type: 'string', description: 'Text to type into focused window' },
        key: { type: 'string', description: 'Key to press (e.g. enter, tab, esc, win, f5, backspace, space, up, down)' },
        keys: { type: 'array', items: { type: 'string' }, description: 'Keys for hotkey combo (e.g. ["ctrl", "v"])' },
        clicks: { type: 'number', description: 'Scroll amount (positive for up, negative for down)' },
        windowTitle: { type: 'string', description: 'Window title substring to find and focus before typing or clicking (e.g. "ChatGPT", "Chrome", "Notepad")' },
        app: { type: 'string', description: 'App name, command or protocol to launch (e.g. "chatgpt", "chrome", "explorer")' },
      },
      required: ['action'],
    },
  },
  {
    name: 'run_command',
    description:
      'Execute a Windows PowerShell or CMD command with live stdout/stderr capture (Windows OS only — never use bash syntax like /dev/null or rm -rf). Prefer native file tools for file reads/writes/searches. Set background=true for long builds (Gradle/APK, Flutter, packaging, installs) or servers — once background=true returns, stop calling tools immediately and never poll status in a loop.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Command text to execute' },
        shell: { type: 'string', enum: ['powershell', 'cmd'], description: 'Target shell (default powershell)' },
        cwd: { type: 'string', description: 'Working directory (defaults to configured workspace or Desktop)' },
        background: { type: 'boolean', description: 'Run as background task/server and return after startup output instead of blocking or polling' },
      },
      required: ['command'],
    },
  },
  {
    name: 'generate_image',
    description:
      'Generate high-quality AI images, illustrations, artwork, concept art, logos, or 3D visuals from a descriptive text prompt. Works across all AI models without API keys. The generated image is saved locally to disk and attached to the chat turn with zoom preview.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Detailed description of the image to generate (scene, subject, lighting, colors, style, composition)',
        },
        style: {
          type: 'string',
          enum: ['photorealistic', 'anime', '3d', 'digital_art', 'cinematic', 'illustration', 'sketch'],
          description: 'Artistic style preset (optional)',
        },
        aspect_ratio: {
          type: 'string',
          enum: ['1:1', '16:9', '9:16', '4:3', '3:4', '21:9'],
          description: 'Aspect ratio of the generated image (defaults to 1:1 square: 1024x1024)',
        },
        width: {
          type: 'number',
          description: 'Custom width in pixels (e.g. 1024, 1280). Clamped between 256 and 2048.',
        },
        height: {
          type: 'number',
          description: 'Custom height in pixels (e.g. 1024, 720). Clamped between 256 and 2048.',
        },
        model: {
          type: 'string',
          enum: ['flux', 'flux-realism', 'flux-anime', 'flux-3d', 'turbo'],
          description: 'Generation model engine (default: flux)',
        },
        seed: {
          type: 'number',
          description: 'Seed for reproducible generation (optional)',
        },
        filename: {
          type: 'string',
          description: 'Optional custom filename to save on disk (e.g. "dragon.jpg")',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'manage_plugins',
    description:
      'Inspect, list, check, and test connected plugins and accounts in Lumas (Cloudflare, Vercel, Gmail, Google Meet, Microsoft Outlook, Teams, SharePoint). Supports checking whether Cloudflare plugin account has Workers AI image generation permissions.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'accounts', 'check', 'check_image_gen', 'read'],
          description: 'Action to perform: "list" or "accounts" to list installed plugin accounts; "check" to test credentials; "check_image_gen" to check if Cloudflare has Workers AI image generation permissions; "read" to query plugin resources.',
        },
        service: {
          type: 'string',
          description: 'Service name: cloudflare, vercel, gmail, meet, outlook-email, outlook-calendar, sharepoint, teams',
        },
        accountId: {
          type: 'string',
          description: 'Optional account ID for specific account actions',
        },
        query: {
          type: 'string',
          description: 'Optional search query for read action',
        },
      },
      required: ['action'],
    },
  },
]

const MAX_STEP_TERMINAL_CHARS = 32_768
const MAX_TOOL_OUTPUT_PREVIEW_CHARS = 4_000

const BROWSER_TOOL_NAMES = new Set(['browser_navigate', 'browser_inspect', 'browser_control', 'browser_screenshot', 'browser_network'])
const READ_ONLY_TOOL_NAMES = new Set([
  'list_directory',
  'read_file',
  'search_files',
  'search_text',
  'git_inspect',
  'file_metadata',
  'system_diagnostics',
  'system_info',
])

const BUILTIN_GLOBAL_TOOLS = new Set(['manage_providers', 'manage_skills', 'manage_mcp_servers', 'manage_plugins', 'read_plugin', 'computer_control', 'generate_image'])

function availableTools(settings: AppSettings, mode: ChatMode, hasBrowser = true): ToolDefinition[] {
  if (mode === 'chat') {
    const imgTool = AGENT_TOOLS.find(tool => tool.name === 'generate_image')
    return imgTool ? [imgTool] : []
  }
  const enabled = new Set(settings.enabledSkills ?? AGENT_SKILL_IDS)
  return AGENT_TOOLS.filter(tool => {
    if (BUILTIN_GLOBAL_TOOLS.has(tool.name)) return true
    if (tool.name === 'run_command') return enabled.has('terminal')
    if (tool.name === 'system_diagnostics') return enabled.has('diagnostics')
    if (BROWSER_TOOL_NAMES.has(tool.name)) return hasBrowser && enabled.has('browser')
    if (!settings.workspacePath && mode !== 'full_access') return false
    return enabled.has(tool.name.startsWith('git_') ? 'git' : 'workspace')
  }).map(tool => {
    if (mode !== 'full_access') return tool
    if (tool.name === 'delete_file') {
      return { ...tool, description: 'Delete a single file at any workspace or absolute filesystem path (Full access enabled — runs immediately).' }
    }
    if (tool.description.includes('inside the configured project workspace') || tool.description.includes('within the configured workspace')) {
      return {
        ...tool,
        description: tool.description
          .replace('inside the configured project workspace', 'in the workspace or any local filesystem path (Full access enabled)')
          .replace('within the configured workspace', 'in the workspace or any local filesystem path (Full access enabled)'),
      }
    }
    return tool
  })
}

function truncateToolPreview(text: string, maxChars = MAX_TOOL_OUTPUT_PREVIEW_CHARS): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n… (truncated)`
}

function appendBoundedOutput(existing: string | undefined, chunk: string): string {
  const next = (existing || '') + chunk
  if (next.length <= MAX_STEP_TERMINAL_CHARS) return next
  return `…\n${next.slice(next.length - MAX_STEP_TERMINAL_CHARS)}`
}

function resolveCommandCwd(workspaceRoot: string | undefined, requestedCwd: unknown): string {
  if (typeof requestedCwd === 'string' && requestedCwd.trim()) {
    return requestedCwd.trim()
  }
  if (workspaceRoot && workspaceRoot.trim()) {
    return workspaceRoot
  }
  const desktop = join(homedir(), 'Desktop')
  return existsSync(desktop) ? desktop : process.cwd()
}

function formatToolStepMeta(
  toolName: string,
  args: Record<string, unknown>,
  defaultCwd: string,
): { label: string; detail?: string; command?: string; shell?: ShellKind; cwd?: string } {
  switch (toolName) {
    case 'run_command': {
      const shell: ShellKind = args.shell === 'cmd' ? 'cmd' : 'powershell'
      const cmd = typeof args.command === 'string' ? args.command.trim() : ''
      const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : defaultCwd
      return {
        label: shell === 'cmd' ? 'Command Prompt' : 'PowerShell',
        detail: cwd,
        command: cmd,
        shell,
        cwd,
      }
    }
    case 'list_directory':
      return { label: 'Listed', detail: typeof args.path === 'string' && args.path !== '.' ? args.path : 'workspace' }
    case 'read_file':
      return { label: 'Analyzed', detail: typeof args.path === 'string' ? args.path : undefined }
    case 'search_files':
      return { label: 'Search files', detail: typeof args.query === 'string' ? args.query : undefined }
    case 'search_text':
      return { label: 'Search text', detail: typeof args.pattern === 'string' ? args.pattern : undefined }
    case 'write_file':
      return { label: 'Writing', detail: typeof args.path === 'string' ? args.path : undefined }
    case 'edit_file':
      return { label: 'Editing', detail: typeof args.path === 'string' ? args.path : undefined }
    case 'delete_file':
      return { label: 'Deleting', detail: typeof args.path === 'string' ? args.path : undefined }
    case 'rename_file':
      return {
        label: 'Moved',
        detail:
          typeof args.fromPath === 'string' && typeof args.toPath === 'string'
            ? `${args.fromPath} -> ${args.toPath}`
            : undefined,
      }
    case 'revert_file':
      return { label: 'Revert file', detail: typeof args.path === 'string' ? args.path : undefined }
    case 'file_metadata':
      return { label: 'File metadata', detail: typeof args.path === 'string' ? args.path : undefined }
    case 'git_inspect':
      return { label: 'Git inspect', detail: typeof args.action === 'string' ? args.action : 'status' }
    case 'git_manage':
      return {
        label: 'Git manage',
        detail:
          typeof args.action === 'string'
            ? `${args.action}${typeof args.branchName === 'string' ? `: ${args.branchName}` : ''}`
            : undefined,
      }
    case 'system_diagnostics':
    case 'system_info':
      return { label: 'System diagnostics', detail: typeof args.scope === 'string' ? args.scope : 'summary' }
    case 'read_image':
      return { label: 'Read image', detail: typeof args.path === 'string' ? args.path : undefined }
    case 'browser_navigate':
      return { label: 'Browser navigate', detail: typeof args.url === 'string' ? args.url : undefined }
    case 'browser_inspect':
      return { label: 'Browser inspect', detail: typeof args.selector === 'string' ? args.selector : 'page DOM' }
    case 'browser_control': {
      const action = typeof args.action === 'string' ? args.action : 'action'
      const target = typeof args.selector === 'string' ? args.selector : typeof args.script === 'string' ? 'custom script' : undefined
      return { label: `Browser ${action}`, detail: target }
    }
    case 'browser_screenshot':
      return { label: 'Browser screenshot', detail: 'Capture visible page' }
    case 'computer_control': {
      const action = typeof args.action === 'string' ? args.action : 'control'
      const detail = action === 'type' ? (typeof args.text === 'string' ? `"${args.text.slice(0, 30)}"` : 'text')
        : action === 'click' || action === 'double_click' || action === 'right_click' ? (typeof args.x === 'number' && typeof args.y === 'number' ? `(${args.x}, ${args.y})` : 'at cursor')
        : action === 'move' ? (typeof args.x === 'number' && typeof args.y === 'number' ? `to (${args.x}, ${args.y})` : 'cursor')
        : action === 'press' ? (typeof args.key === 'string' ? `[${args.key}]` : 'key')
        : action === 'hotkey' ? (Array.isArray(args.keys) ? args.keys.join('+') : 'keys')
        : action === 'focus_window' ? (typeof args.windowTitle === 'string' ? `Focus "${args.windowTitle}"` : 'Focus window')
        : action === 'launch_app' ? (typeof args.app === 'string' ? `Launch ${args.app}` : 'Launch app')
        : action === 'screenshot' ? 'Scan desktop screen'
        : action
      return { label: `PC ${action}`, detail }
    }
    case 'browser_network': {
      const action = typeof args.action === 'string' ? args.action : 'list'
      const detail = action === 'get' ? (typeof args.requestId === 'string' ? `Request ${args.requestId}` : 'Get request')
        : action === 'replay' ? (typeof args.requestId === 'string' ? `Check ${args.requestId}` : 'Replay backend')
        : action === 'latest' ? `Inspect latest ${typeof args.count === 'number' ? args.count : 5} requests & responses`
        : action === 'save' ? 'Save network capture'
        : typeof args.filter === 'string' && args.filter.trim() ? `Filter "${args.filter.trim()}"`
        : 'Inspect network traffic'
      return { label: `Browser network (${action})`, detail }
    }
    case 'manage_providers':
      return {
        label: args.action === 'add' ? 'Verify and add provider' : 'List AI providers',
        detail: typeof args.name === 'string' ? args.name : typeof args.baseUrl === 'string' ? args.baseUrl : undefined,
      }
    case 'manage_skills':
      return {
        label: args.action === 'install_from_url' || args.action === 'install' ? 'Installing skill' : 'Manage skills',
        detail: typeof args.url === 'string' ? args.url : typeof args.name === 'string' ? args.name : typeof args.action === 'string' ? args.action : undefined,
      }
    case 'manage_mcp_servers':
      return {
        label: args.action === 'add' ? 'Configure MCP' : 'Manage MCP',
        detail: typeof args.name === 'string' ? args.name : typeof args.command === 'string' ? args.command : typeof args.action === 'string' ? args.action : undefined,
      }
    case 'manage_plugins':
      return {
        label: args.action === 'check_image_gen' ? 'Check Cloudflare Image Gen' : args.action === 'check' ? 'Test plugin connection' : 'Inspect plugins',
        detail: typeof args.service === 'string' ? args.service : typeof args.action === 'string' ? args.action : undefined,
      }
    case 'read_plugin':
      return {
        label: 'Read plugin data',
        detail: typeof args.service === 'string' ? args.service : undefined,
      }
    default:
      if (toolName.startsWith('mcp__')) {
        const [, serverSlug, ...fnParts] = toolName.split('__')
        return { label: `MCP · ${serverSlug || 'server'}`, detail: fnParts.join('__') || toolName }
      }
      return { label: toolName }
  }
}

interface TurnTracker {
  messageId: string
  appendThinking: (blockId: string, delta: string) => void
  appendText: (blockId: string, delta: string) => void
  upsertStep: (step: ChatToolStep) => void
  appendStepOutput: (stepId: string, chunk: string) => void
  attachImage: (attachment: Attachment, bytes: Buffer) => void
  setErrorFallback: (text: string) => void
  finalize: (status: 'complete' | 'error') => void
}

interface PendingApproval {
  conversationId: string
  resolve: (decision: { approved: boolean; editedCommand?: string }) => void
}

export interface SendMessageInput {
  conversationId: string
  content: string
  providerId: string
  modelId: string
  mode: ChatMode
  intelligence: IntelligenceLevel
  attachments: PreparedAttachment[]
}

interface SilentResumeContext {
  targetAssistantMessageId: string
  hiddenNote: string
}

const MAX_STEP_TOOLS = 72
const MAX_STEP_MCP_SCHEMA_BYTES = 85_000
const MAX_INJECTED_SKILLS_CHARS = 12_000
const MAX_SINGLE_SKILL_CHARS = 6_000
const MAX_HISTORY_CHARS = 64_000

function isFreeModelEntry(model: { id: string; name?: string }): boolean {
  return /:free\b|\(free\)/i.test(model.id) || (typeof model.name === 'string' && /\(free\)\s*$/i.test(model.name))
}

function isSyntheticErrorAssistantMessage(msg: ChatMessage): boolean {
  if (msg.role !== 'assistant' || msg.status !== 'error') return false
  if (msg.steps && msg.steps.length > 0) return false
  const text = msg.content.trim()
  return /^(?:Error:|The turn was interrupted\.|\[Generation stopped\])/i.test(text)
}

function selectMcpToolsForBudget(
  mcpDefs: ToolDefinition[],
  remainingSlots: number,
  maxBytes: number,
  relevanceQuery?: string,
): ToolDefinition[] {
  if (mcpDefs.length === 0 || remainingSlots <= 0) return []
  const compactDescription = (desc: string) => (desc.length > 160 ? `${desc.slice(0, 157)}...` : desc)
  if (mcpDefs.length <= remainingSlots && JSON.stringify(mcpDefs).length <= maxBytes) {
    return mcpDefs
  }

  const tokens = Array.from(
    new Set(
      (relevanceQuery || '')
        .toLowerCase()
        .split(/[^a-z0-9_]+/)
        .filter((part) => part.length >= 3),
    ),
  )

  const scored = mcpDefs.map((tool, index) => {
    const nameLower = tool.name.toLowerCase()
    const descLower = tool.description.toLowerCase()
    let score = 0
    for (const token of tokens) {
      if (nameLower.includes(token)) score += 6
      else if (descLower.includes(token)) score += 2
    }
    if (/(?:status|session|list|inspect|info|search|analyze|read|help)/.test(nameLower)) {
      score += 1
    }
    const candidate: ToolDefinition = {
      ...tool,
      description: compactDescription(tool.description),
    }
    return { candidate, score, index }
  })

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index))

  const selected: ToolDefinition[] = []
  let usedBytes = 2
  for (const item of scored) {
    if (selected.length >= remainingSlots) break
    const size = JSON.stringify(item.candidate).length + 1
    if (usedBytes + size > maxBytes && selected.length > 0) continue
    selected.push(item.candidate)
    usedBytes += size
  }
  return selected
}

function applySkillAndHistoryBudgets(
  adapterMessages: AdapterMessage[],
  customSkills: Array<{ name: string; instructions: string }>,
): void {
  const currentRequest = adapterMessages[adapterMessages.length - 1]
  if (customSkills.length > 0 && currentRequest?.role === 'user') {
    let remainingBudget = MAX_INJECTED_SKILLS_CHARS
    const blocks: string[] = []
    for (const skill of customSkills) {
      if (remainingBudget < 300) {
        blocks.push(`## ${skill.name}\n(Active skill omitted from inline prompt due to size budget.)`)
        continue
      }
      const cap = Math.min(MAX_SINGLE_SKILL_CHARS, remainingBudget)
      const body = skill.instructions.length > cap
        ? `${skill.instructions.slice(0, cap - 40)}\n… [skill truncated to fit prompt budget]`
        : skill.instructions
      blocks.push(`## ${skill.name}\n${body}`)
      remainingBudget -= body.length
    }
    currentRequest.content = `My enabled skills\n\n${blocks.join('\n\n')}\n\nMy request\n\n${currentRequest.content}`
  }

  // Trim oldest conversation history turns if total prompt chars exceed safe history budget.
  const totalHistoryChars = adapterMessages
    .slice(1, -1)
    .reduce((sum, msg) => sum + msg.content.length, 0)
  if (totalHistoryChars <= MAX_HISTORY_CHARS) return

  let dropUntil = 1
  let currentChars = totalHistoryChars
  while (dropUntil < adapterMessages.length - 2 && currentChars > MAX_HISTORY_CHARS) {
    currentChars -= adapterMessages[dropUntil].content.length
    dropUntil += 1
  }
  while (dropUntil < adapterMessages.length - 1 && adapterMessages[dropUntil].role !== 'user') {
    dropUntil += 1
  }
  if (dropUntil > 1) {
    adapterMessages.splice(1, dropUntil - 1)
  }
}

function buildStepRelevanceQuery(historyMessages: ChatMessage[], silentResumeNote?: string): string {
  const recentUsers = historyMessages.filter((m) => m.role === 'user').slice(-2).map((m) => m.content)
  return [...recentUsers, silentResumeNote ?? ''].filter(Boolean).join(' ')
}

function appendUserAdapterMessage(target: AdapterMessage[], next: Extract<AdapterMessage, { role: 'user' }>): void {
  const prev = target[target.length - 1]
  if (prev?.role === 'user') {
    if (prev.content.trim() === next.content.trim()) {
      prev.images = next.images ?? prev.images
      return
    }
    prev.content = [prev.content, next.content].filter(Boolean).join('\n\n')
    const mergedImages = [...(prev.images ?? []), ...(next.images ?? [])]
    prev.images = mergedImages.length ? mergedImages : undefined
    return
  }
  target.push(next)
}

export class AgentOrchestrator {
  private voiceSessionEnded = false
  private readonly activeRuns = new Map<string, AbortController>()
  private readonly pendingApprovals = new Map<string, PendingApproval>()
  private readonly fileSnapshots = new Map<string, Map<string, string | null>>()
  private readonly backgroundSteps = new Map<number, { conversationId: string; messageId: string; step: ChatToolStep }>()
  private readonly stoppedBackgroundPids = new Set<number>()
  private readonly backgroundFollowups = new Map<string, Array<{ input: SendMessageInput; targetAssistantMessageId: string; hiddenNote: string }>>()
  private readonly liveTurns = new Map<string, () => ChatMessage | undefined>()
  private readonly liveImages = new Map<string, Buffer>()
  readonly pluginAccounts: PluginAccounts

  constructor(
    private readonly db: LumasDatabase,
    private readonly emitEvent: (event: ChatEvent) => void,
    private readonly getBrowser?: () => WorkspaceBrowser | undefined,
    private readonly mcpManager?: McpManager,
    private readonly getComputerControl?: () => ComputerControlManager | undefined,
    private readonly turnStore: LumasDatabase = db,
  ) {
    this.pluginAccounts = new PluginAccounts(this.db)
  }

  /** Voice uses the same providers and tool managers with a separate in-memory conversation store. */
  forVoice(store: LumasDatabase, emit: (event: ChatEvent) => void): AgentOrchestrator {
    return new AgentOrchestrator(this.db, event => {
      if (event.type === 'providers_updated' || event.type === 'settings_updated') this.emitEvent(event)
      else emit(event)
    }, this.getBrowser, this.mcpManager, this.getComputerControl, store)
  }

  endVoiceSession() {
    this.voiceSessionEnded = true
  }

  private async buildStepTools(mode: ChatMode, workspacePath: string | undefined, relevanceQuery?: string): Promise<ToolDefinition[]> {
    const latestSettings = this.db.getSettings()
    const base = availableTools({ ...latestSettings, workspacePath }, mode, Boolean(this.getBrowser))
    if (mode === 'chat' || !this.mcpManager || !(latestSettings.mcpServers?.length)) {
      return base
    }
    await this.mcpManager.ensureSynced(latestSettings.mcpServers)
    const mcpDefs: ToolDefinition[] = this.mcpManager.getActiveTools().map((tool) => ({
      name: tool.namespacedName,
      description: `[MCP: ${tool.serverName}] ${tool.description}`,
      parameters: tool.inputSchema,
    }))
    const remainingSlots = Math.max(0, MAX_STEP_TOOLS - base.length)
    return [...base, ...selectMcpToolsForBudget(mcpDefs, remainingSlots, MAX_STEP_MCP_SCHEMA_BYTES, relevanceQuery)]
  }

  stopBackgroundCommand(pid: number): boolean {
    const killed = killBackgroundPid(pid)
    const entry = this.backgroundSteps.get(pid)
    if (entry) {
      this.stoppedBackgroundPids.add(pid)
      this.backgroundSteps.delete(pid)
      entry.step.background = false
      entry.step.status = 'error'
      entry.step.output = appendBoundedOutput(entry.step.output, '\n[Process stopped by user]')
      const savedMessage = this.turnStore.getMessages(entry.conversationId).find(message => message.id === entry.messageId)
      if (savedMessage) {
        const savedSteps = [...(savedMessage.steps ?? [])]
        const savedIndex = savedSteps.findIndex(item => item.id === entry.step.id)
        if (savedIndex >= 0) savedSteps[savedIndex] = { ...entry.step }
        else savedSteps.push({ ...entry.step })
        this.turnStore.saveMessage({ ...savedMessage, steps: savedSteps })
      }
      this.emitEvent({
        type: 'tool_step',
        conversationId: entry.conversationId,
        messageId: entry.messageId,
        step: { ...entry.step },
      })
    }
    return killed
  }

  isRunning(conversationId: string): boolean {
    return this.activeRuns.has(conversationId)
  }

  getLiveMessage(conversationId: string): ChatMessage | undefined {
    return this.liveTurns.get(conversationId)?.()
  }

  getLiveBackgroundSteps(conversationId: string): Array<{ messageId: string; step: ChatToolStep }> {
    const active: Array<{ messageId: string; step: ChatToolStep }> = []
    for (const entry of this.backgroundSteps.values()) {
      if (entry.conversationId === conversationId) {
        active.push({ messageId: entry.messageId, step: { ...entry.step } })
      }
    }
    return active
  }

  getAllLiveBackgroundSteps(): Array<{ conversationId: string; messageId: string; stepId: string }> {
    const active: Array<{ conversationId: string; messageId: string; stepId: string }> = []
    for (const entry of this.backgroundSteps.values()) {
      active.push({ conversationId: entry.conversationId, messageId: entry.messageId, stepId: entry.step.id })
    }
    return active
  }

  getLiveImage(imageId: string): Buffer | undefined {
    return this.liveImages.get(imageId)
  }

  cancelAll(): void {
    for (const id of this.activeRuns.keys()) this.cancelGeneration(id)
  }

  /** Save any in-flight partial assistant output and mark the conversation as interrupted before app quit. */
  preserveInterruptedTurns(): void {
    for (const [conversationId, getSnapshot] of this.liveTurns.entries()) {
      try {
        const partial = getSnapshot()
        if (partial) {
          const hasBody =
            partial.content.trim().length > 0 ||
            Boolean(partial.thinking?.trim()) ||
            Boolean(partial.steps && partial.steps.length > 0) ||
            Boolean(partial.attachments && partial.attachments.length > 0)
          if (hasBody) {
            const finalizedSteps = partial.steps?.map((step) =>
              step.status === 'running' || step.status === 'awaiting_approval'
                ? { ...step, status: 'error' as const, output: step.output || 'Interrupted when app closed.' }
                : step,
            )
            this.turnStore.saveMessage({ ...partial, steps: finalizedSteps, status: 'error' })
          }
        }
        const saved = this.turnStore.getMessages(conversationId)
        const lastUser = [...saved].reverse().find((m) => m.role === 'user')
        if (lastUser) {
          this.turnStore.saveInterruptedTask(
            conversationId,
            lastUser.content,
            lastUser.attachments ? JSON.stringify(lastUser.attachments) : null,
          )
        }
      } catch {
        // Best-effort preservation on shutdown
      }
    }
  }

  private captureSnapshotIfUnset(
    conversationId: string,
    workspaceRoot: string | undefined,
    targetPath: string,
    allowOutsideWorkspace = false,
  ): void {
    try {
      const resolvedKey = resolveWorkspacePath(workspaceRoot, targetPath, allowOutsideWorkspace)
      let map = this.fileSnapshots.get(conversationId)
      if (!map) {
        map = new Map()
        this.fileSnapshots.set(conversationId, map)
      }
      if (!map.has(resolvedKey)) {
        const snap = readFileSnapshot(workspaceRoot, targetPath, allowOutsideWorkspace)
        if (snap !== undefined) map.set(resolvedKey, snap)
      }
    } catch {
      // Snapshot capture is best-effort
    }
  }

  cancelGeneration(conversationId: string): void {
    const controller = this.activeRuns.get(conversationId)
    if (controller && !controller.signal.aborted) {
      controller.abort(new Error('Generation cancelled by user'))
    this.getComputerControl?.()?.hideOverlay()
    }
    for (const [requestId, pending] of this.pendingApprovals.entries()) {
      if (pending.conversationId === conversationId) {
        this.pendingApprovals.delete(requestId)
        pending.resolve({ approved: false })
      }
    }
  }

  forgetConversation(conversationId: string): void {
    this.backgroundFollowups.delete(conversationId)
    this.cancelGeneration(conversationId)
    this.liveTurns.delete(conversationId)
    this.fileSnapshots.delete(conversationId)
    for (const [pid, entry] of this.backgroundSteps) {
      if (entry.conversationId === conversationId) this.stopBackgroundCommand(pid)
    }
  }

  respondToApproval(requestId: string, approved: boolean, editedCommand?: string): void {
    const pending = this.pendingApprovals.get(requestId)
    if (!pending) return
    this.pendingApprovals.delete(requestId)
    pending.resolve({ approved, editedCommand })
  }

  private requestApproval(
    conversationId: string,
    command: string,
    shell: ShellKind,
    cwd: string,
    sensitive: boolean,
    signal: AbortSignal,
    context?: { messageId?: string; stepId?: string },
  ): Promise<{ approved: boolean; editedCommand?: string }> {
    if (signal.aborted) {
      return Promise.resolve({ approved: false })
    }
    const requestId = randomUUID()
    return new Promise((resolve) => {
      const onAbort = () => {
        if (this.pendingApprovals.delete(requestId)) {
          resolve({ approved: false })
        }
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.pendingApprovals.set(requestId, {
        conversationId,
        resolve: (decision) => {
          signal.removeEventListener('abort', onAbort)
          resolve(decision)
        },
      })
      this.emitEvent({
        type: 'approval',
        requestId,
        conversationId,
        messageId: context?.messageId,
        stepId: context?.stepId,
        command,
        shell,
        cwd,
        sensitive,
      })
    })
  }

  private async approveToolStep(
    conversationId: string,
    turn: TurnTracker,
    step: ChatToolStep,
    command: string,
    shell: ShellKind,
    cwd: string,
    sensitive: boolean,
    signal: AbortSignal,
  ): Promise<{ approved: boolean; editedCommand?: string }> {
    step.status = 'awaiting_approval'
    step.command = step.command || command
    step.shell = step.shell || shell
    step.cwd = step.cwd || cwd
    step.sensitive = sensitive
    turn.upsertStep(step)

    const decision = await this.requestApproval(
      conversationId,
      command,
      shell,
      cwd,
      sensitive,
      signal,
      { messageId: turn.messageId, stepId: step.id },
    )
    if (decision.approved) {
      if (decision.editedCommand && decision.editedCommand.trim()) {
        step.command = decision.editedCommand.trim()
      }
      step.status = 'running'
      turn.upsertStep(step)
    } else {
      step.status = 'error'
      step.output = signal.aborted ? 'Cancelled by user.' : 'User denied approval.'
      turn.upsertStep(step)
    }
    return decision
  }

  private createTurnTracker(conversationId: string, streamResponses: boolean, resumeMessage?: ChatMessage): TurnTracker {
    const message: ChatMessage = resumeMessage
      ? {
          ...resumeMessage,
          thinking: resumeMessage.thinking || '',
          steps: resumeMessage.steps ? resumeMessage.steps.map((s) => ({ ...s })) : [],
          timeline: resumeMessage.timeline ? resumeMessage.timeline.map((item) => ({ ...item })) : [],
          attachments: resumeMessage.attachments ? resumeMessage.attachments.map((att) => ({ ...att })) : undefined,
          status: 'streaming',
        }
      : {
          id: randomUUID(),
          conversationId,
          role: 'assistant',
          content: '',
          thinking: '',
          steps: [],
          timeline: [],
          status: 'streaming',
          createdAt: new Date().toISOString(),
        }
    let emitted = Boolean(resumeMessage)
    const attachedImages: Array<{ id: string; bytes: Buffer }> = []
    const persistedImageIds = new Set<string>()
    let lastCheckpointAt = 0
    const snapshot = (): ChatMessage => ({
      ...message,
      thinking: message.thinking || undefined,
      steps: message.steps ? message.steps.map((s) => ({ ...s })) : [],
      timeline: message.timeline ? message.timeline.map((item) => ({ ...item })) : [],
      attachments: message.attachments ? message.attachments.map((att) => ({ ...att })) : undefined,
    })
    const persistCheckpoint = (force = false) => {
      const now = Date.now()
      if (!force && now - lastCheckpointAt < 1500) return
      if (!this.turnStore.getConversation(conversationId)) return
      const hasBody =
        message.content.trim().length > 0 ||
        Boolean(message.thinking?.trim()) ||
        Boolean(message.steps && message.steps.length > 0) ||
        attachedImages.length > 0
      if (!hasBody) return
      lastCheckpointAt = now
      try {
        const unsavedImages = attachedImages.filter((img) => !persistedImageIds.has(img.id))
        if (unsavedImages.length > 0) {
          this.turnStore.saveMessageWithImages(snapshot(), unsavedImages)
          for (const img of unsavedImages) persistedImageIds.add(img.id)
        } else {
          this.turnStore.saveMessage(snapshot())
        }
      } catch {
        // Checkpointing is best-effort
      }
    }
    const ensureEmitted = () => {
      if (!emitted) {
        emitted = true
        const initial = snapshot()
        if (!streamResponses) {
          initial.content = ''
          initial.thinking = undefined
          initial.timeline = []
        }
        this.emitEvent({ type: 'message', message: initial })
      }
    }
    const finishOpenThinking = () => {
      for (const item of message.timeline || []) {
        if (item.kind === 'thinking' && !item.done) item.done = true
      }
    }

    this.liveTurns.set(conversationId, () => (emitted ? snapshot() : undefined))

    return {
      messageId: message.id,
      appendThinking: (blockId: string, delta: string) => {
        if (!delta) return
        if (streamResponses) ensureEmitted()
        message.thinking = (message.thinking || '') + delta
        const items = (message.timeline ||= [])
        const existing = items.find((item): item is Extract<ChatTimelineItem, { kind: 'thinking' }> => item.id === blockId && item.kind === 'thinking')
        if (existing) {
          existing.text += delta
        } else {
          items.push({ id: blockId, kind: 'thinking', text: delta })
        }
        if (streamResponses) this.emitEvent({ type: 'thinking_delta', conversationId, messageId: message.id, blockId, delta })
        persistCheckpoint()
      },
      appendText: (blockId: string, delta: string) => {
        if (!delta) return
        if (streamResponses) ensureEmitted()
        finishOpenThinking()
        const items = (message.timeline ||= [])
        const existing = items.find((item): item is Extract<ChatTimelineItem, { kind: 'text' }> => item.id === blockId && item.kind === 'text')
        let emitDelta = delta
        if (existing) {
          existing.text += delta
        } else {
          if (message.content.length > 0 && !message.content.endsWith('\n')) {
            emitDelta = `\n\n${delta}`
          }
          items.push({ id: blockId, kind: 'text', text: delta })
        }
        message.content += emitDelta
        if (streamResponses) this.emitEvent({ type: 'delta', conversationId, messageId: message.id, blockId, delta: emitDelta })
        persistCheckpoint()
      },
      upsertStep: (step: ChatToolStep) => {
        ensureEmitted()
        finishOpenThinking()
        const steps = (message.steps ||= [])
        const idx = steps.findIndex((item) => item.id === step.id)
        const cloned = { ...step }
        if (idx >= 0) steps[idx] = cloned
        else steps.push(cloned)
        const items = (message.timeline ||= [])
        if (!items.some((item) => item.kind === 'tool' && item.stepId === step.id)) {
          items.push({ id: `tl-${step.id}`, kind: 'tool', stepId: step.id })
        }
        this.emitEvent({ type: 'tool_step', conversationId, messageId: message.id, step: cloned })
        if (step.status !== 'running') persistCheckpoint(true)
      },
      appendStepOutput: (stepId: string, chunk: string) => {
        if (!chunk) return
        const step = message.steps?.find((item) => item.id === stepId)
        if (step) {
          step.output = appendBoundedOutput(step.output, chunk)
          persistCheckpoint()
        }
      },
      attachImage: (attachment: Attachment, bytes: Buffer) => {
        const id = attachment.id || randomUUID()
        const entry: Attachment = { ...attachment, id }
        const list = (message.attachments ||= [])
        if (list.length < ATTACHMENT_LIMITS.files) {
          list.push(entry)
          attachedImages.push({ id, bytes })
          this.liveImages.set(id, bytes)
          if (emitted) {
            this.emitEvent({ type: 'message', message: snapshot() })
          }
          persistCheckpoint(true)
        }
      },
      setErrorFallback: (text: string) => {
        if (!message.content.trim()) {
          ensureEmitted()
          message.content = text
          const items = (message.timeline ||= [])
          items.push({ id: randomUUID(), kind: 'text', text })
        }
      },
      finalize: (status: 'complete' | 'error') => {
        this.liveTurns.delete(conversationId)
        if (!this.turnStore.getConversation(conversationId)) return
        finishOpenThinking()
        message.status = status
        const hasBody =
          message.content.trim().length > 0 ||
          Boolean(message.thinking?.trim()) ||
          Boolean(message.steps && message.steps.length > 0) ||
          Boolean(message.attachments && message.attachments.length > 0)
        if (hasBody || status === 'error') {
          const finalMsg = snapshot()
          const unsavedImages = attachedImages.filter((img) => !persistedImageIds.has(img.id))
          if (unsavedImages.length > 0) {
            this.turnStore.saveMessageWithImages(finalMsg, unsavedImages)
            for (const img of unsavedImages) persistedImageIds.add(img.id)
          } else {
            this.turnStore.saveMessage(finalMsg)
          }
          for (const image of attachedImages) {
            this.liveImages.delete(image.id)
          }
          this.emitEvent({ type: 'message', message: finalMsg })
        } else {
          for (const image of attachedImages) {
            this.liveImages.delete(image.id)
          }
        }
      },
    }
  }

  private buildSystemPrompt(
    mode: ChatMode,
    intelligence: IntelligenceLevel,
    settings: AppSettings,
    runtime?: { modelId: string; modelName?: string; providerName?: string },
  ): string {
    const budget = INTELLIGENCE_BUDGETS[intelligence]
    const parts = [
      DEFAULT_SYSTEM_INSTRUCTIONS,
      LUMAS_CREATOR_INFO,
      PROVIDER_MANAGEMENT_GUIDANCE,
      budget.guidance,
      `Current execution mode: ${mode.toUpperCase()}.`,
    ]
    if (runtime?.modelId) {
      const display = runtime.modelName && runtime.modelName !== runtime.modelId
        ? `${runtime.modelName} (${runtime.modelId})`
        : runtime.modelId
      parts.push(
        `Current AI model running on Lumas: ${display}${runtime.providerName ? ` via provider "${runtime.providerName}"` : ''} (intelligence level: ${intelligence.toUpperCase()}). When asked which model you are or what model powers Lumas, always state this exact model name/ID: \`${runtime.modelId}\`${runtime.modelName && runtime.modelName !== runtime.modelId ? ` (${runtime.modelName})` : ''}.`,
      )
    }
    if (mode === 'chat') {
      parts.push('Chat mode: file editing and terminal tools are disabled, but you have native image generation via generate_image.')
    } else if (mode === 'agent') {
      parts.push('Agent mode: workspace read tools run directly; file writes and shell commands require user approval.')
    } else if (mode === 'full_access') {
      parts.push('Full access mode: all shell commands, file operations (including paths outside the workspace), git actions, and browser controls execute immediately without approval prompts or path restrictions.')
    } else {
      parts.push('Autonomous mode: routine workspace actions execute automatically; destructive, privileged, or out-of-workspace operations require user approval.')
    }
    if (settings.workspacePath) {
      parts.push(`Active workspace directory: ${settings.workspacePath}`)
    } else if (mode === 'full_access') {
      parts.push('No project folder is selected; full access mode still allows absolute paths and shell commands anywhere.')
    } else if (mode !== 'chat') {
      parts.push('No project folder is open. For project file work, ask the user to choose a folder with Open project.')
    }
    const enabledSkills = new Set(settings.enabledSkills ?? AGENT_SKILL_IDS)
    if (mode !== 'chat' && this.getBrowser && enabledSkills.has('browser')) {
      parts.push(
        'Built-in Lumas Agent Browser & Network Inspector enabled: use browser_navigate (opens site in live Agent Browser window), browser_inspect (returns DOM text, interactive selectors, and element rect {x,y,width,height}), browser_control (controls the browser like a real human with Chromium mouse/keyboard input: click, click_at, double_click, right_click, hover, move, type with optional text/clear/submit, select, scroll, press real key/combos, drag, back, forward, reload, wait, or evaluate), browser_screenshot (captures the live UI and feeds it back to your vision), and browser_network (inspects live captured HTTP/API requests, checks response bodies/headers, replays endpoints from backend, or saves network traffic). Always verify UI layouts visually with browser_screenshot and check live network responses with browser_network(action="latest") when diagnosing form submissions, auth errors, or web actions.',
      )
      const autoSavePath = this.getBrowser?.()?.getAutoSavePath() ?? (settings.workspacePath ? `${settings.workspacePath}/.lumas/browser_network_capture.json` : 'browser_network_capture.json')
      parts.push(
        `Browser Networking tools status: ${settings.browserNetworkTools ? 'ACTIVE (auto-recording in real time)' : 'READY'}. All browser HTTP/HTTPS requests & responses are captured and saved to '${autoSavePath}'. Whenever you submit forms, register, or click buttons, call browser_network(action="latest", count=5) to see the live server responses and error messages!`,
      )
    }
    if (settings.profileName?.trim()) {
      parts.push(
        `User profile name: ${settings.profileName.trim()}. Address or refer to the user by this name naturally when appropriate.`,
      )
    }
    const mcpServers = (settings.mcpServers ?? []).filter((s) => s.enabled)
    if (mcpServers.length > 0) {
      parts.push(
        `Configured MCP servers (${mcpServers.length} enabled): ${mcpServers
          .map((s) => `${s.name} (${s.transport === 'stdio' ? `${s.command} ${(s.args ?? []).join(' ')}`.trim() : s.url})`)
          .join(', ')}. Their discovered tools appear as mcp__* functions.`,
      )
    }
    if (settings.globalInstructions.trim()) {
      parts.push(`User global instructions:\n${settings.globalInstructions.trim()}`)
    }
    const projectInstructions = loadProjectInstructions(settings.workspacePath)
    if (projectInstructions) {
      parts.push(`Project-specific instructions:\n${projectInstructions}`)
    }
    return parts.join('\n\n')
  }

  async runMessage(input: SendMessageInput, silentResume?: SilentResumeContext): Promise<void> {
    if (this.activeRuns.has(input.conversationId)) {
      throw new Error('A generation is already in progress for this conversation')
    }
    this.turnStore.clearInterruptedTask(input.conversationId)
    const controller = new AbortController()
    this.activeRuns.set(input.conversationId, controller)
    try {
      await this.runTurn(input, controller, silentResume)
    } finally {
      this.liveTurns.delete(input.conversationId)
      this.activeRuns.delete(input.conversationId)
      const browser = this.getBrowser?.()
      if (browser && browser.getControlMode() === 'agent' && this.activeRuns.size === 0) {
        browser.setControlMode('idle')
      }
      this.getComputerControl?.()?.hideOverlay()
      this.emitEvent({ type: 'done', conversationId: input.conversationId })
      this.startQueuedBackgroundFollowup(input.conversationId)
    }
  }

  private queueBackgroundFollowup(
    input: SendMessageInput,
    targetAssistantMessageId: string,
    hiddenNote: string,
  ): void {
    const queue = this.backgroundFollowups.get(input.conversationId) ?? []
    queue.push({ input: { ...input, attachments: [] }, targetAssistantMessageId, hiddenNote })
    this.backgroundFollowups.set(input.conversationId, queue)
    if (!this.activeRuns.has(input.conversationId)) this.startQueuedBackgroundFollowup(input.conversationId)
  }

  private startQueuedBackgroundFollowup(conversationId: string): void {
    if (this.activeRuns.has(conversationId)) return
    const queue = this.backgroundFollowups.get(conversationId)
    const next = queue?.shift()
    if (!next) return
    if (!queue?.length) this.backgroundFollowups.delete(conversationId)
    void this.runMessage(next.input, {
      targetAssistantMessageId: next.targetAssistantMessageId,
      hiddenNote: next.hiddenNote,
    }).catch(error => {
      this.emitEvent({
        type: 'error', conversationId,
        message: error instanceof Error ? error.message : 'Could not resume after the background task completed.',
      })
    })
  }

  private async runTurn(input: SendMessageInput, controller: AbortController, silentResume?: SilentResumeContext): Promise<void> {
    const conversation = this.turnStore.getConversation(input.conversationId)
    if (!conversation) {
      throw new Error(`Conversation not found: ${input.conversationId}`)
    }

    const provider = this.db.getDecryptedProvider(input.providerId)
    if (!provider || !provider.record.enabled) {
      throw new Error('Selected AI provider is missing or disabled')
    }

    const modelId = input.modelId.trim() || provider.record.modelId
    if (!modelId) {
      throw new Error('No model selected for the active provider')
    }

    const attachedImages: Array<{ id: string; bytes: Buffer }> = []
    const attachments = input.attachments.map(({ bytes, documentBytes, ...file }) => {
      if (!bytes) return file
      const id = randomUUID()
      attachedImages.push({ id, bytes })
      return { ...file, id }
    })
    const imageTotal = attachedImages.reduce((size, image) => size + image.bytes.length, 0)
    const catalog = this.db.listModels()
    const selectedCatalogModel = catalog.find(model => model.providerId === provider.record.id && model.id === modelId)
    const acceptsImages = (providerId: string, id: string) =>
      modelAcceptsImages(catalog.find(model => model.providerId === providerId && model.id === id)) !== false
    const primaryAcceptsImages = acceptsImages(input.providerId, modelId)
    if (attachedImages.length && !primaryAcceptsImages) throw new Error(`${modelId} does not accept images. Choose a vision model or remove the image.`)
    const attachmentSections = extractAttachmentContext(input.attachments.filter(file => !file.bytes))
    // Persist conversation's latest mode/model/intelligence selection
    this.turnStore.saveConversationSettings(input.conversationId, {
      providerId: provider.record.id,
      modelId,
      mode: input.mode,
      intelligence: input.intelligence,
      expertId: conversation.expertId,
    })

    // Auto-title new conversations from the first user prompt
    const existingMessages = this.turnStore.getMessages(input.conversationId)
    if (!silentResume && existingMessages.length === 0 && conversation.title === 'New Chat') {
      const generatedTitle = (input.content.trim() || attachments[0]?.name || 'New Chat').replace(/\s+/g, ' ').slice(0, 48)
      this.turnStore.renameConversation(input.conversationId, generatedTitle)
    }

    let userMessage: ChatMessage | undefined
    if (!silentResume) {
      userMessage = {
        id: randomUUID(),
        conversationId: input.conversationId,
        role: 'user',
        content: input.content,
        attachments: attachments.length ? attachments : undefined,
        status: 'complete',
        createdAt: new Date().toISOString(),
      }
      this.turnStore.saveUserMessageWithImages(userMessage, attachedImages)
      this.emitEvent({ type: 'message', message: userMessage })
    }

    const budget = INTELLIGENCE_BUDGETS[input.intelligence]

    if (!silentResume && (input.mode === 'autonomous' || input.mode === 'full_access')) {
      const activationId = randomUUID()
      const isFullAccess = input.mode === 'full_access'
      this.emitEvent({
        type: 'activity',
        id: activationId,
        status: 'complete',
        label: isFullAccess ? 'Full access mode activated for this request' : 'Autonomous mode activated for this request',
        detail: isFullAccess
          ? 'Commands, file changes, and tools run immediately with no approvals or restrictions.'
          : 'Destructive, privileged, and sensitive operations still require approval.',
      })
      this.turnStore.appendAuditLog({
        conversationId: input.conversationId,
        actionType: isFullAccess ? 'full_access_activation' : 'autonomous_activation',
        commandOrTarget: `intelligence=${input.intelligence}`,
        sensitive: false,
        approved: true,
      })
    }

    const settings = this.db.getSettings()
    const currentSettings = { ...settings, workspacePath: conversation.workspacePath }
    const savedHistory = existingMessages.filter(
      (msg) => (msg.role === 'user' || msg.role === 'assistant') && !isSyntheticErrorAssistantMessage(msg),
    )
    const historyMessages = silentResume
      ? (currentSettings.rememberContext === false ? savedHistory.slice(-2) : savedHistory)
      : (currentSettings.rememberContext === false && userMessage
          ? [userMessage]
          : userMessage
            ? [...savedHistory, userMessage]
            : savedHistory)

    const expertId = conversation.expertId ?? settings.activeExpertId
    const expert = expertId ? this.db.getExperts().find(item => item.id === expertId) : undefined
    const adapterMessages: AdapterMessage[] = [
      {
        role: 'system',
        content: this.buildSystemPrompt(input.mode, input.intelligence, currentSettings, {
          modelId,
          modelName: selectedCatalogModel?.name,
          providerName: provider.record.name,
        }) + (expert ? `\n\nActive expert: ${expert.name}\n${expert.systemPrompt}\n${expert.instructions ?? ''}` : '')
          + (this.turnStore !== this.db ? `\n\nYou are speaking in a live voice call in the Lumas Windows app. Local time: ${new Date().toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' })}. Reply naturally in brief speakable sentences. Report tool outcomes accurately.` : ''),
      },
    ]

    // Keep the latest turn intact and use the remaining image budget for recent context.
    let remainingImageBytes = ATTACHMENT_LIMITS.imageBytes - imageTotal
    const imageContext = new Map(attachedImages.map(image => [image.id, image.bytes]))
    if (primaryAcceptsImages) {
      for (const previous of historyMessages.slice(0, -1).reverse()) {
        for (const image of previous.attachments ?? []) {
          if (!image.id || !image.mimeType.startsWith('image/') || image.size > remainingImageBytes) continue
          const bytes = this.turnStore.getMessageImage(image.id)
          if (bytes && bytes.length <= remainingImageBytes) {
            imageContext.set(image.id, bytes)
            remainingImageBytes -= bytes.length
          }
        }
      }
    }

    for (let i = 0; i < historyMessages.length; i++) {
      const msg = historyMessages[i]
      const isLatestUser = !silentResume && i === historyMessages.length - 1 && msg.role === 'user'
      if (msg.role === 'user') {
        const text = [msg.content, ...(isLatestUser ? attachmentSections : [])]
        const images = []
        for (const file of msg.attachments ?? []) {
          if (!file.mimeType.startsWith('image/')) continue
          const bytes = file.id && imageContext.get(file.id)
          if (bytes) images.push({ mimeType: file.mimeType, base64Data: bytes.toString('base64') })
          text.push(bytes ? `Attached image: ${file.name}` : `Earlier attachment: ${file.name} (image data omitted).`)
        }
        appendUserAdapterMessage(adapterMessages, {
          role: 'user',
          content: text.filter(Boolean).join('\n\n'),
          images: images.length ? images : undefined,
        })
      } else if (msg.role === 'assistant' && msg.content.trim()) {
        adapterMessages.push({ role: 'assistant', content: msg.content })
      }
    }

    if (silentResume) {
      const lastAdapterMsg = adapterMessages[adapterMessages.length - 1]
      if (lastAdapterMsg?.role === 'user') {
        lastAdapterMsg.content = `${lastAdapterMsg.content}\n\n${silentResume.hiddenNote}`
      } else {
        adapterMessages.push({ role: 'user', content: silentResume.hiddenNote })
      }
    } else {
      const selectedSkills = (currentSettings.customSkills ?? []).filter(skill => skill.enabled)
      applySkillAndHistoryBudgets(adapterMessages, selectedSkills)
    }
    const relevanceQuery = buildStepRelevanceQuery(historyMessages, silentResume?.hiddenNote)
    const initialTools = await this.buildStepTools(input.mode, currentSettings.workspacePath, relevanceQuery)
    let currentStepTools = initialTools
    let totalToolCalls = 0
    let activeCandidate: { provider: typeof provider; modelId: string; apiKeyIndex?: number } = {
      provider,
      modelId,
      apiKeyIndex: 0,
    }
    let lastToolSignature = ''
    let repeatedToolCount = 0
    let repeatedToolErrors = 0
    const resumeAssistant = silentResume
      ? existingMessages.find(msg => msg.id === silentResume.targetAssistantMessageId && msg.role === 'assistant')
      : undefined
    const turn = this.createTurnTracker(input.conversationId, this.turnStore !== this.db || currentSettings.streamResponses !== false, resumeAssistant)
    if (resumeAssistant) {
      this.emitEvent({ type: 'message', message: { ...resumeAssistant, status: 'streaming' } })
    }

    const effectiveMaxSteps = silentResume ? Math.min(budget.maxSteps, 2) : budget.maxSteps
    const effectiveTimeoutMs = silentResume ? Math.min(budget.requestTimeoutMs, 35_000) : budget.requestTimeoutMs

    try {
      for (let step = 0; step < effectiveMaxSteps; step++) {
        if (controller.signal.aborted) {
          if (silentResume) {
            turn.finalize('complete')
          } else {
            turn.setErrorFallback('[Generation stopped]')
            turn.finalize('error')
          }
          break
        }

        const stepActivityId = randomUUID()
        const thinkingBlockId = `think-${step}-${randomUUID()}`
        const textBlockId = `text-${step}-${randomUUID()}`
        this.emitEvent({
          type: 'activity',
          id: stepActivityId,
          conversationId: input.conversationId,
          status: 'running',
          label: `Step ${step + 1}: Querying ${activeCandidate.provider.record.name}`,
          detail: `${activeCandidate.modelId} (${input.mode}/${input.intelligence})`,
        })

        currentStepTools = step === 0 ? initialTools : await this.buildStepTools(input.mode, currentSettings.workspacePath, relevanceQuery)
        const isFinalWrapUpStep = step === effectiveMaxSteps - 1 && totalToolCalls > 0 && currentStepTools.length > 0
        const stepMessages: AdapterMessage[] = isFinalWrapUpStep
          ? [
              ...adapterMessages,
              {
                role: 'system',
                content:
                  'Step budget reached. Do not call tools; concisely summarize what you completed, any command output or URLs, and what remains if unfinished.',
              },
            ]
          : adapterMessages

        const activeToolsForStep = (silentResume && step === 0)
          ? currentStepTools.filter(t => t.name === 'read_file' || t.name === 'get_file_metadata' || t.name === 'list_directory')
          : (isFinalWrapUpStep ? [] : currentStepTools)

        let completion: AdapterCompletion | undefined
        let stepEmittedOutput = false
        const stepStartedAt = Date.now()
        let firstTokenMs: number | undefined
        const estimatedPromptChars = stepMessages.reduce((sum, msg) => sum + msg.content.length, 0) + JSON.stringify(activeToolsForStep).length
        try {
          const fallbackRefs = Array.isArray(currentSettings.fallbackModels) ? currentSettings.fallbackModels : []
          const candidates: Array<{
            provider: typeof provider
            modelId: string
            apiKeyIndex?: number
          }> = [activeCandidate]

          for (const ref of fallbackRefs) {
            if (!ref?.providerId || !ref?.modelId) continue
            if (imageContext.size && !acceptsImages(ref.providerId, ref.modelId)) continue
            const candidateProvider = this.db.getDecryptedProvider(ref.providerId)
            if (!candidateProvider?.record.enabled) continue
            const isDuplicate = candidates.some(
              (c) =>
                c.provider.record.id === candidateProvider.record.id &&
                c.modelId === ref.modelId &&
                (c.apiKeyIndex ?? 0) === (ref.apiKeyIndex ?? 0),
            )
            if (!isDuplicate) {
              candidates.push({
                provider: candidateProvider,
                modelId: ref.modelId,
                apiKeyIndex: ref.apiKeyIndex,
              })
            }
          }

          let lastCandidateError: unknown
          for (let candidateIdx = 0; candidateIdx < candidates.length; candidateIdx++) {
            const candidate = candidates[candidateIdx]
            try {
              completion = await executeWithProviderResilience(
                {
                  provider: candidate.provider,
                  startKeyIndex: candidate.apiKeyIndex,
                  maxRetries: currentSettings.maxRetries ?? 9,
                  maxConcurrency: currentSettings.maxConcurrency ?? 4,
                  signal: controller.signal,
                  hasEmittedOutput: () => stepEmittedOutput,
                  onStatus: (detail) => {
                    this.emitEvent({
                      type: 'activity',
                      id: stepActivityId,
                      conversationId: input.conversationId,
                      status: 'running',
                      label: `Step ${step + 1} retrying`,
                      detail,
                    })
                  },
                },
                (attemptProvider, meta) => {
                  if (meta.attempt > 0) {
                    stepEmittedOutput = false
                  }
                  return streamProviderChat(
                    {
                      provider: attemptProvider,
                      modelId: candidate.modelId,
                      messages: stepMessages,
                      tools: activeToolsForStep,
                      intelligence: input.intelligence,
                      signal: controller.signal,
                      timeoutMs: effectiveTimeoutMs,
                    },
                    {
                      onDelta: (delta) => {
                        if (firstTokenMs === undefined) firstTokenMs = Date.now() - stepStartedAt
                        stepEmittedOutput = true
                        turn.appendText(textBlockId, delta)
                      },
                      onThinkingDelta: (delta) => {
                        if (firstTokenMs === undefined) firstTokenMs = Date.now() - stepStartedAt
                        stepEmittedOutput = true
                        turn.appendThinking(thinkingBlockId, delta)
                      },
                    },
                  )
                },
              )
              activeCandidate = candidate
              break
            } catch (candidateErr) {
              lastCandidateError = candidateErr
              const errKind = classifyProviderError(candidateErr, controller.signal)
              const isTimeout = /timed out|timeout|stalled|etimedout/i.test(
                candidateErr instanceof Error ? candidateErr.message : String(candidateErr)
              )
              const hasNextCandidate = candidateIdx + 1 < candidates.length
              if (errKind === 'abort' || (stepEmittedOutput && !isTimeout) || (!hasNextCandidate && !isTimeout)) {
                throw candidateErr
              }
              const nextCandidate = candidates[candidateIdx + 1]
              this.emitEvent({
                type: 'activity',
                id: stepActivityId,
                conversationId: input.conversationId,
                status: 'running',
                label: `Step ${step + 1} failover`,
                detail: `${candidate.modelId} unavailable (${candidateErr instanceof Error ? candidateErr.message.slice(0, 80) : errKind}); switching to ${nextCandidate.modelId}...`,
              })
            }
          }
          if (!completion) {
            throw lastCandidateError instanceof Error ? lastCandidateError : new Error('All configured models failed')
          }
          const latencyMs = Date.now() - stepStartedAt
          const authPrompt = completion.usage?.promptTokens
          const authCompletion = completion.usage?.completionTokens
          const authTotal = completion.usage?.totalTokens
          const hasAuthoritative =
            typeof authTotal === 'number' || typeof authPrompt === 'number' || typeof authCompletion === 'number'
          const estPromptTokens = Math.max(1, Math.ceil(estimatedPromptChars / 4))
          const estCompletionTokens = Math.max(
            completion.content.length + (completion.thinking?.length ?? 0) > 0 ? 1 : 0,
            Math.ceil((completion.content.length + (completion.thinking?.length ?? 0) + JSON.stringify(completion.toolCalls).length) / 4),
          )
          const promptTokens = typeof authPrompt === 'number' ? authPrompt : estPromptTokens
          const completionTokens = typeof authCompletion === 'number' ? authCompletion : estCompletionTokens
          const totalTokens = typeof authTotal === 'number' ? authTotal : promptTokens + completionTokens
          this.turnStore.recordUsage({
            conversationId: input.conversationId,
            providerId: activeCandidate.provider.record.id,
            providerName: activeCandidate.provider.record.name,
            modelId: activeCandidate.modelId,
            promptTokens,
            completionTokens,
            totalTokens,
            source: hasAuthoritative ? 'authoritative' : 'estimated',
            status: 'ok',
            latencyMs,
            firstTokenMs,
          })
        } catch (err) {
          if (!controller.signal.aborted) {
            this.turnStore.recordUsage({
              conversationId: input.conversationId,
              providerId: activeCandidate.provider.record.id,
              providerName: activeCandidate.provider.record.name,
              modelId: activeCandidate.modelId,
              promptTokens: Math.max(1, Math.ceil(estimatedPromptChars / 4)),
              completionTokens: 0,
              totalTokens: Math.max(1, Math.ceil(estimatedPromptChars / 4)),
              source: 'estimated',
              status: 'error',
              latencyMs: Date.now() - stepStartedAt,
              firstTokenMs,
            })
          }
          const message = err instanceof Error ? err.message : 'Provider request failed'
          if (silentResume) {
            const isExitZero = silentResume.hiddenNote.includes('Exit code: 0')
            const fallbackSummary = isExitZero
              ? '\n\n**Process finished successfully** (exit code 0).'
              : '\n\n**Process exited with an error.** (See terminal output above)'
            turn.appendText(textBlockId, fallbackSummary)
            turn.finalize('complete')
            this.emitEvent({
              type: 'activity',
              id: stepActivityId,
              conversationId: input.conversationId,
              status: 'complete',
              label: `Step ${step + 1} completed`,
              detail: isExitZero ? 'Exited with code 0' : 'Exited with error',
            })
            return
          }
          turn.setErrorFallback(controller.signal.aborted ? '[Generation stopped]' : `Error: ${message}`)
          turn.finalize('error')
          this.emitEvent({
            type: 'activity',
            id: stepActivityId,
            conversationId: input.conversationId,
            status: 'error',
            label: `Step ${step + 1} failed`,
            detail: message,
          })
          if (!controller.signal.aborted) {
            this.emitEvent({ type: 'error', conversationId: input.conversationId, message })
          }
          return
        }

        this.emitEvent({
          type: 'activity',
          id: stepActivityId,
          conversationId: input.conversationId,
          status: 'complete',
          label: `Step ${step + 1} completed`,
          detail:
            completion.toolCalls.length > 0
              ? `${completion.toolCalls.length} tool call(s) requested`
              : 'Response complete',
        })

        const hasExecutableCalls =
          completion.toolCalls.length > 0 &&
          (input.mode !== 'chat' || completion.toolCalls.some(tc => tc.name === 'generate_image'))

        if (!hasExecutableCalls) {
          if (!completion.content.trim() && !completion.thinking?.trim()) {
            turn.setErrorFallback('The model returned an empty response. Please try again or switch models.')
          }
          turn.finalize('complete')
          return
        }

        const stepSignature =
          completion.toolCalls.length === 1
            ? `${completion.toolCalls[0].name}:${completion.toolCalls[0].argumentsJson}`
            : ''
        if (stepSignature && stepSignature === lastToolSignature) {
          repeatedToolCount += 1
        } else {
          lastToolSignature = stepSignature
          repeatedToolCount = stepSignature ? 1 : 0
          repeatedToolErrors = 0
        }

        adapterMessages.push({
          role: 'assistant',
          content: completion.content,
          toolCalls: completion.toolCalls,
        })

        const stepImages: AdapterImagePart[] = []
        let stepImageBytes = 0

        const canParallelizeBatch =
          completion.toolCalls.length > 1 &&
          totalToolCalls + completion.toolCalls.length <= budget.maxToolCalls &&
          repeatedToolErrors < 3 &&
          repeatedToolCount < 8 &&
          completion.toolCalls.every(call => READ_ONLY_TOOL_NAMES.has(call.name))

        if (canParallelizeBatch) {
          totalToolCalls += completion.toolCalls.length
          const results = await Promise.all(
            completion.toolCalls.map(call =>
              !currentStepTools.some(tool => tool.name === call.name)
                ? Promise.resolve(`The ${call.name} tool is unavailable for this request.`)
                : this.executeToolCall(
                    input.conversationId,
                    input.mode,
                    currentSettings.workspacePath,
                    budget.commandTimeoutMs,
                    call,
                    controller.signal,
                    turn,
                  ),
            ),
          )
          for (let i = 0; i < completion.toolCalls.length; i++) {
            const call = completion.toolCalls[i]
            adapterMessages.push({
              role: 'tool',
              toolCallId: call.id,
              toolName: call.name,
              content: results[i],
            })
          }
          repeatedToolErrors = 0
        } else {
          for (const call of completion.toolCalls) {
            if (controller.signal.aborted) break
            if (totalToolCalls >= budget.maxToolCalls) {
              const limitMessage = `Tool call limit (${budget.maxToolCalls}) reached for intelligence level ${input.intelligence.toUpperCase()}.`
              adapterMessages.push({
                role: 'tool',
                toolCallId: call.id,
                toolName: call.name,
                content: limitMessage,
              })
              continue
            }
            if (repeatedToolErrors >= 3 || repeatedToolCount >= 8) {
              adapterMessages.push({
                role: 'tool',
                toolCallId: call.id,
                toolName: call.name,
                content: `Loop prevented: ${call.name} was called with identical arguments repeatedly without progress. Choose a different action or respond to the user directly.`,
              })
              continue
            }
            totalToolCalls += 1
            const resultText = !currentStepTools.some(tool => tool.name === call.name)
              ? `The ${call.name} tool is unavailable for this request.`
              : await this.executeToolCall(
                input.conversationId,
                input.mode,
                currentSettings.workspacePath,
                budget.commandTimeoutMs,
                call,
                controller.signal,
                turn,
                (img) => {
                  const approxBytes = Math.ceil((img.base64Data.length * 3) / 4)
                  if (stepImageBytes + approxBytes <= ATTACHMENT_LIMITS.imageBytes) {
                    stepImageBytes += approxBytes
                    stepImages.push(img)
                  }
                },
              )
            if (stepSignature && (resultText.startsWith('Tool error') || resultText.startsWith('User denied'))) {
              repeatedToolErrors += 1
            } else {
              repeatedToolErrors = 0
            }
            adapterMessages.push({
              role: 'tool',
              toolCallId: call.id,
              toolName: call.name,
              content: resultText,
            })
          }
        }

        if (stepImages.length > 0) {
          if (acceptsImages(activeCandidate.provider.record.id, activeCandidate.modelId)) {
            adapterMessages.push({
              role: 'user',
              content: 'Visual image output from the tool call(s) above for your inspection:',
              images: stepImages,
            })
          } else {
            adapterMessages.push({
              role: 'user',
              content: 'Note: Tool captured an image attachment for the user, though the active model may not support visual input.',
            })
          }
        }

        if (controller.signal.aborted) {
          turn.setErrorFallback('[Generation stopped]')
          turn.finalize('error')
          return
        }

        if (step === budget.maxSteps - 1) {
          turn.appendText(
            `cap-${step}`,
            `Stopped after reaching the step limit (${budget.maxSteps}) for ${input.intelligence.toUpperCase()} intelligence.`,
          )
          turn.finalize('complete')
        }
      }
    } catch (reason) {
      turn.setErrorFallback(reason instanceof Error ? reason.message : 'The turn was interrupted.')
      turn.finalize('error')
      throw reason
    }
  }

  private async executeToolCall(
    conversationId: string,
    mode: ChatMode,
    workspaceRoot: string | undefined,
    commandTimeoutMs: number,
    call: AdapterToolCall,
    signal: AbortSignal,
    turn: TurnTracker,
    onToolImage?: (image: AdapterImagePart) => void,
  ): Promise<string> {
    // Defense in depth: Chat mode must never execute any tools except generate_image
    if (mode === 'chat' && call.name !== 'generate_image') {
      return 'Tool execution is blocked in Chat mode.'
    }

    const settings = this.db.getSettings()
    const isDynamicMcp = call.name.startsWith('mcp__') && Boolean(this.mcpManager?.resolveTool(call.name))
    if (!isDynamicMcp && !availableTools({ ...settings, workspacePath: workspaceRoot }, mode, Boolean(this.getBrowser)).some(tool => tool.name === call.name)) {
      return `The ${call.name} tool is disabled in the current settings.`
    }
    const activityId = randomUUID()
    const startedAt = Date.now()
    let args: Record<string, unknown>
    try {
      args = call.argumentsJson ? (JSON.parse(call.argumentsJson) as Record<string, unknown>) : {}
    } catch {
      this.emitEvent({
        type: 'activity',
        id: activityId,
        conversationId,
        status: 'error',
        label: `Invalid arguments for ${call.name}`,
      })
      turn.upsertStep({
        id: activityId,
        name: call.name,
        status: 'error',
        label: call.name,
        output: `Invalid JSON tool arguments for ${call.name}`,
        durationMs: Date.now() - startedAt,
      })
      return `Invalid JSON tool arguments for ${call.name}`
    }

    const meta = formatToolStepMeta(call.name, args, resolveCommandCwd(workspaceRoot, args.cwd))
    const step: ChatToolStep = {
      id: activityId,
      name: call.name,
      status: 'running',
      label: meta.label,
      detail: meta.detail,
      command: meta.command,
      shell: meta.shell,
      cwd: meta.cwd,
    }
    turn.upsertStep(step)

    const activityLabel = (() => {
      if (typeof args.path === 'string') {
        if (call.name === 'write_file') return `Writing ${args.path}`
        if (call.name === 'edit_file') return `Editing ${args.path}`
        if (call.name === 'delete_file') return `Deleting ${args.path}`
        if (call.name === 'read_file') return `Analyzing ${args.path}`
      }
      return `Running ${call.name}`
    })()

    this.emitEvent({
      type: 'activity',
      id: activityId,
      conversationId,
      status: 'running',
      label: activityLabel,
      detail: typeof args.path === 'string' ? args.path : typeof args.command === 'string' ? args.command.slice(0, 120) : undefined,
    })

    const unrestricted = mode === 'full_access'
    let stepOutputOverride: string | undefined

    try {
      let output: string
      switch (call.name) {
        case 'list_directory':
          output = listDirectoryTool(
            workspaceRoot,
            typeof args.path === 'string' ? args.path : '.',
            typeof args.depth === 'number' ? args.depth : 2,
            unrestricted,
          )
          break

        case 'read_file': {
          if (typeof args.path !== 'string') throw new Error('path is required')
          output = readFileTool(
            workspaceRoot,
            args.path,
            typeof args.startLine === 'number' ? args.startLine : 1,
            typeof args.endLine === 'number' ? args.endLine : undefined,
            unrestricted,
          )
          const match = output.match(/^File:\s+.+?\(lines\s+(\d+)-(\d+)/)
          step.label = 'Analyzed'
          step.filePath = args.path
          if (match) {
            step.lineRange = `#L${match[1]}-${match[2]}`
          }
          break
        }

        case 'search_files':
          if (typeof args.query !== 'string') throw new Error('query is required')
          output = searchFilesTool(
            workspaceRoot,
            args.query,
            typeof args.maxResults === 'number' ? args.maxResults : 50,
            unrestricted,
          )
          break

        case 'search_text':
          if (typeof args.pattern !== 'string') throw new Error('pattern is required')
          output = searchTextTool(
            workspaceRoot,
            args.pattern,
            typeof args.path === 'string' ? args.path : '.',
            typeof args.maxResults === 'number' ? args.maxResults : 40,
            unrestricted,
          )
          break

        case 'git_inspect': {
          const action =
            args.action === 'diff' || args.action === 'log' || args.action === 'branches'
              ? args.action
              : 'status'
          output = await runGitReadOnlyTool(workspaceRoot, action, unrestricted)
          break
        }

        case 'git_manage': {
          const action =
            args.action === 'create_branch' || args.action === 'switch_branch' || args.action === 'commit'
              ? args.action
              : undefined
          if (!action) throw new Error('Valid git_manage action is required')
          if (mode === 'agent') {
            const detail =
              action === 'commit'
                ? `[Git Commit] ${typeof args.message === 'string' ? args.message : ''}`
                : `[Git ${action}] ${typeof args.branchName === 'string' ? args.branchName : ''}`
            const decision = await this.approveToolStep(
              conversationId,
              turn,
              step,
              detail,
              'powershell',
              workspaceRoot || process.cwd(),
              false,
              signal,
            )
            if (!decision.approved && signal.aborted) {
              return 'Generation cancelled by user.'
            }
            this.turnStore.appendAuditLog({
              conversationId,
              actionType: `git_${action}`,
              commandOrTarget: detail,
              cwd: workspaceRoot,
              sensitive: false,
              approved: decision.approved,
            })
            if (!decision.approved) {
              this.emitEvent({ type: 'activity', id: activityId, conversationId, status: 'error', label: `Denied git_manage (${action})` })
              return `User denied approval for git ${action}.`
            }
          }
          output = await runGitManageTool(
            workspaceRoot,
            action,
            {
              branchName: typeof args.branchName === 'string' ? args.branchName : undefined,
              message: typeof args.message === 'string' ? args.message : undefined,
              files: Array.isArray(args.files) ? args.files.filter((x): x is string => typeof x === 'string') : undefined,
            },
            unrestricted,
          )
          break
        }

        case 'file_metadata':
          if (typeof args.path !== 'string') throw new Error('path is required')
          output = getFileMetadataTool(workspaceRoot, args.path, unrestricted)
          break

        case 'system_diagnostics':
        case 'system_info': {
          const scope =
            args.scope === 'processes' || args.scope === 'disk' || args.scope === 'network'
              ? args.scope
              : 'summary'
          output = await getSystemDiagnosticsTool(scope)
          break
        }

        case 'write_file': {
          if (typeof args.path !== 'string' || typeof args.content !== 'string') {
            throw new Error('path and content are required')
          }
          const pre = readTextForDiff(workspaceRoot, args.path, unrestricted)
          step.label = pre.existed ? 'Editing' : 'Creating'
          step.filePath = args.path
          step.fileAction = pre.existed ? 'edited' : 'created'
          step.folderCreated = pre.missingParentFolder
          turn.upsertStep(step)
          const isSensitive = /(^|[\\/])\.env/i.test(args.path)
          if (!unrestricted && (mode === 'agent' || isSensitive)) {
            const decision = await this.approveToolStep(
              conversationId,
              turn,
              step,
              `[File Write] ${args.path} (${Buffer.byteLength(args.content, 'utf8')} bytes)`,
              'powershell',
              workspaceRoot || process.cwd(),
              isSensitive,
              signal,
            )
            if (!decision.approved && signal.aborted) {
              return 'Generation cancelled by user.'
            }
            this.turnStore.appendAuditLog({
              conversationId,
              actionType: 'write_file',
              commandOrTarget: args.path,
              cwd: workspaceRoot,
              sensitive: isSensitive,
              approved: decision.approved,
            })
            if (!decision.approved) {
              this.emitEvent({ type: 'activity', id: activityId, conversationId, status: 'error', label: `Denied write_file: ${args.path}` })
              return `User denied approval to write ${args.path}.`
            }
          }
          this.captureSnapshotIfUnset(conversationId, workspaceRoot, args.path, unrestricted)
          output = writeFileTool(workspaceRoot, args.path, args.content, unrestricted)
          const stats = computeTextChangeStats(pre.text, args.content)
          step.label = pre.existed ? 'Edited' : 'Created'
          step.fileAction = pre.existed ? 'edited' : 'created'
          step.addedLines = stats.addedLines
          step.removedLines = stats.removedLines
          step.addedWords = stats.addedWords
          step.removedWords = stats.removedWords
          stepOutputOverride = [
            pre.missingParentFolder ? `Created folder: ${pre.missingParentFolder}/` : '',
            `${step.label} ${args.path} (+${stats.addedLines} -${stats.removedLines} lines, +${stats.addedWords} -${stats.removedWords} words)`,
            stats.diffPreview,
          ].filter(Boolean).join('\n\n')
          break
        }

        case 'edit_file': {
          if (typeof args.path !== 'string' || typeof args.oldText !== 'string' || typeof args.newText !== 'string') {
            throw new Error('path, oldText, and newText are required')
          }
          const pre = readTextForDiff(workspaceRoot, args.path, unrestricted)
          step.label = 'Editing'
          step.filePath = args.path
          step.fileAction = 'edited'
          turn.upsertStep(step)
          const isSensitive = /(^|[\\/])\.env/i.test(args.path)
          if (!unrestricted && (mode === 'agent' || isSensitive)) {
            const decision = await this.approveToolStep(
              conversationId,
              turn,
              step,
              `[File Edit] ${args.path}`,
              'powershell',
              workspaceRoot || process.cwd(),
              isSensitive,
              signal,
            )
            if (!decision.approved && signal.aborted) {
              return 'Generation cancelled by user.'
            }
            this.turnStore.appendAuditLog({
              conversationId,
              actionType: 'edit_file',
              commandOrTarget: args.path,
              cwd: workspaceRoot,
              sensitive: isSensitive,
              approved: decision.approved,
            })
            if (!decision.approved) {
              this.emitEvent({ type: 'activity', id: activityId, conversationId, status: 'error', label: `Denied edit_file: ${args.path}` })
              return `User denied approval to edit ${args.path}.`
            }
          }
          this.captureSnapshotIfUnset(conversationId, workspaceRoot, args.path, unrestricted)
          output = editFileTool(workspaceRoot, args.path, args.oldText, args.newText, Boolean(args.replaceAll), unrestricted)
          const post = readTextForDiff(workspaceRoot, args.path, unrestricted)
          const stats = computeTextChangeStats(pre.text, post.text)
          step.label = 'Edited'
          step.addedLines = stats.addedLines
          step.removedLines = stats.removedLines
          step.addedWords = stats.addedWords
          step.removedWords = stats.removedWords
          stepOutputOverride = [
            `Edited ${args.path} (+${stats.addedLines} -${stats.removedLines} lines, +${stats.addedWords} -${stats.removedWords} words)`,
            stats.diffPreview,
          ].filter(Boolean).join('\n\n')
          break
        }

        case 'rename_file': {
          if (typeof args.fromPath !== 'string' || typeof args.toPath !== 'string') {
            throw new Error('fromPath and toPath are required')
          }
          resolveWorkspacePath(workspaceRoot, args.fromPath, unrestricted)
          const destPre = readTextForDiff(workspaceRoot, args.toPath, unrestricted)
          step.label = 'Moving'
          step.filePath = args.toPath
          step.fileAction = 'renamed'
          step.folderCreated = destPre.missingParentFolder
          if (mode === 'agent') {
            const decision = await this.approveToolStep(
              conversationId,
              turn,
              step,
              `[Move File] ${args.fromPath} -> ${args.toPath}`,
              'powershell',
              workspaceRoot || process.cwd(),
              false,
              signal,
            )
            this.turnStore.appendAuditLog({
              conversationId,
              actionType: 'rename_file',
              commandOrTarget: `${args.fromPath} -> ${args.toPath}`,
              cwd: workspaceRoot,
              sensitive: false,
              approved: decision.approved,
            })
            if (!decision.approved) {
              this.emitEvent({ type: 'activity', id: activityId, conversationId, status: 'error', label: `Denied rename_file` })
              return `User denied approval to rename ${args.fromPath}.`
            }
          }
          output = renameFileTool(workspaceRoot, args.fromPath, args.toPath, unrestricted)
          step.label = 'Moved'
          break
        }

        case 'revert_file': {
          if (typeof args.path !== 'string') throw new Error('path is required')
          const resolvedKey = resolveWorkspacePath(workspaceRoot, args.path, unrestricted)
          const map = this.fileSnapshots.get(conversationId)
          if (!map || !map.has(resolvedKey)) {
            throw new Error(`No pre-edit snapshot recorded for ${args.path} in this conversation`)
          }
          if (mode === 'agent') {
            const decision = await this.approveToolStep(
              conversationId,
              turn,
              step,
              `[Revert File] ${args.path}`,
              'powershell',
              workspaceRoot || process.cwd(),
              false,
              signal,
            )
            if (!decision.approved) {
              return `User denied approval to revert ${args.path}.`
            }
          }
          output = restoreFileSnapshot(workspaceRoot, args.path, map.get(resolvedKey) ?? null, unrestricted)
          break
        }

        case 'delete_file': {
          if (typeof args.path !== 'string') throw new Error('path is required')
          const pre = readTextForDiff(workspaceRoot, args.path, unrestricted)
          step.label = 'Deleting'
          step.filePath = args.path
          step.fileAction = 'deleted'
          if (!unrestricted) {
            // Destructive operation: requires approval in BOTH agent and autonomous modes.
            const decision = await this.approveToolStep(
              conversationId,
              turn,
              step,
              `[Delete File] ${args.path}`,
              'powershell',
              workspaceRoot || process.cwd(),
              true,
              signal,
            )
            if (!decision.approved && signal.aborted) {
              return 'Generation cancelled by user.'
            }
            this.turnStore.appendAuditLog({
              conversationId,
              actionType: 'delete_file',
              commandOrTarget: args.path,
              cwd: workspaceRoot,
              sensitive: true,
              approved: decision.approved,
            })
            if (!decision.approved) {
              this.emitEvent({ type: 'activity', id: activityId, conversationId, status: 'error', label: `Denied delete_file: ${args.path}` })
              return `User denied approval to delete ${args.path}.`
            }
          } else {
            this.turnStore.appendAuditLog({
              conversationId,
              actionType: 'delete_file',
              commandOrTarget: args.path,
              cwd: workspaceRoot,
              sensitive: true,
              approved: true,
            })
          }
          this.captureSnapshotIfUnset(conversationId, workspaceRoot, args.path, unrestricted)
          output = deleteFileTool(workspaceRoot, args.path, unrestricted)
          const delStats = computeTextChangeStats(pre.text, null)
          step.label = 'Deleted'
          step.addedLines = 0
          step.removedLines = delStats.removedLines
          step.addedWords = 0
          step.removedWords = delStats.removedWords
          stepOutputOverride = [
            `Deleted ${args.path} (-${delStats.removedLines} lines, -${delStats.removedWords} words)`,
            delStats.diffPreview,
          ].filter(Boolean).join('\n\n')
          break
        }

        case 'read_image': {
          if (typeof args.path !== 'string' || !args.path.trim()) {
            throw new Error('path is required')
          }
          const resolved = resolveWorkspacePath(workspaceRoot, args.path, unrestricted)
          const stat = statSync(resolved)
          if (!stat.isFile()) throw new Error('Target path is not an image file')
          if (!stat.size || stat.size > ATTACHMENT_LIMITS.perImage) {
            throw new Error('Image exceeds the 5 MiB size limit')
          }
          const bytes = readFileSync(resolved)
          const info = imageSize(bytes)
          const mimeMap: Record<string, string> = {
            png: 'image/png',
            jpg: 'image/jpeg',
            webp: 'image/webp',
            gif: 'image/gif',
          }
          const mimeType = mimeMap[info.type ?? '']
          if (!mimeType || !info.width || !info.height) {
            throw new Error('Supported workspace image formats are PNG, JPEG, WebP, and GIF')
          }
          const imgId = randomUUID()
          turn.attachImage({ id: imgId, name: basename(resolved), path: resolved, mimeType, size: bytes.length }, bytes)
          onToolImage?.({ mimeType, base64Data: bytes.toString('base64') })
          output = JSON.stringify({ path: resolved, mimeType, width: info.width, height: info.height, sizeBytes: bytes.length }, null, 2)
          break
        }

        case 'generate_image': {
          const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
          if (!prompt) throw new Error('prompt is required')

          step.label = `Generating image: "${prompt.slice(0, 48)}..."`
          turn.upsertStep(step)

          // Auto-discover user's configured provider keys for fallback image generation
          const allProviders = this.db.listProviders()
          const geminiProv = allProviders
            .filter(p => p.enabled && (p.kind === 'gemini' || p.id === 'preset-gemini'))
            .map(p => this.db.getDecryptedProvider(p.id))
            .find(p => Boolean(p?.apiKey))
          const geminiApiKey = geminiProv?.apiKey

          const openaiProv = allProviders
            .filter(p => p.enabled && (p.kind === 'openai' || p.kind === 'custom' || p.kind === 'openai_api'))
            .map(p => this.db.getDecryptedProvider(p.id))
            .find(p => Boolean(p?.apiKey && (p.record.baseUrl.includes('openai') || p.record.baseUrl.includes('rev9') || p.record.kind === 'openai')))
          const openaiConfig = openaiProv?.apiKey ? { baseUrl: openaiProv.record.baseUrl, apiKey: openaiProv.apiKey } : undefined

          const pollProv = allProviders
            .filter(p => p.enabled && (p.kind === 'pollinations' || p.id === 'preset-pollinations' || p.name.toLowerCase().includes('pollination') || p.baseUrl.includes('pollinations')))
            .map(p => this.db.getDecryptedProvider(p.id))
            .find(p => Boolean(p?.apiKey))
          const pollinationsApiKey = pollProv?.apiKey || process.env.POLLINATIONS_API_KEY

          const cfProv = allProviders
            .filter(p => p.enabled && (p.kind === 'cloudflare' || p.id === 'preset-cloudflare' || p.name.toLowerCase().includes('cloudflare') || p.baseUrl.includes('cloudflare')))
            .map(p => {
              const dec = this.db.getDecryptedProvider(p.id)
              const match = p.baseUrl.match(/\/accounts\/([^/]+)/i)
              const parsedAcc = match && match[1] !== '{ACCOUNT_ID}' ? match[1] : undefined
              const accountId = dec?.record.accountId || parsedAcc
              return {
                apiKey: dec?.apiKey,
                accountId,
              }
            })
            .find(p => Boolean(p.apiKey && p.accountId && p.accountId !== '{ACCOUNT_ID}'))
          let cloudflareConfig = cfProv?.apiKey && cfProv?.accountId
            ? { accountId: cfProv.accountId, apiToken: cfProv.apiKey }
            : undefined

          if (!cloudflareConfig) {
            try {
              const cfPlugin = this.db.listPluginAccounts().find(a => a.enabled && a.service === 'cloudflare')
              if (cfPlugin) {
                const credsRaw = this.db.readPluginCredentials(cfPlugin.id)
                if (credsRaw) {
                  const creds = JSON.parse(credsRaw) as { token?: string }
                  if (creds.token) {
                    const accRes = await fetch('https://api.cloudflare.com/client/v4/accounts', {
                      headers: { Authorization: `Bearer ${creds.token}` },
                      signal: AbortSignal.timeout(6000),
                    })
                    if (accRes.ok) {
                      const data = (await accRes.json()) as { success: boolean; result?: Array<{ id: string }> }
                      if (data.success && data.result?.[0]?.id) {
                        cloudflareConfig = {
                          accountId: data.result[0].id,
                          apiToken: creds.token,
                        }
                      }
                    }
                  }
                }
              }
            } catch {
              // fallback gracefully
            }
          }

          const generated = await generateImage({
            prompt,
            style: typeof args.style === 'string' ? args.style : undefined,
            aspect_ratio: typeof args.aspect_ratio === 'string' ? args.aspect_ratio : undefined,
            width: typeof args.width === 'number' ? args.width : undefined,
            height: typeof args.height === 'number' ? args.height : undefined,
            model: typeof args.model === 'string' ? args.model : undefined,
            seed: typeof args.seed === 'number' ? args.seed : undefined,
            filename: typeof args.filename === 'string' ? args.filename : undefined,
            workspaceRoot,
            signal,
            geminiApiKey,
            openaiConfig,
            pollinationsApiKey,
            cloudflareConfig,
            onStatus: (statusMsg) => {
              step.label = statusMsg
              turn.upsertStep(step)
            },
          })

          const imgId = randomUUID()
          turn.attachImage(
            {
              id: imgId,
              name: generated.filename,
              path: generated.path,
              mimeType: generated.mimeType,
              size: generated.buffer.length,
            },
            generated.buffer,
          )
          onToolImage?.({
            mimeType: generated.mimeType,
            base64Data: generated.buffer.toString('base64'),
          })

          output = JSON.stringify(
            {
              ok: true,
              prompt: generated.prompt,
              savedTo: generated.path,
              filename: generated.filename,
              width: generated.width,
              height: generated.height,
              model: generated.model,
              sizeBytes: generated.sizeBytes,
              message: `Image generated and saved to "${generated.path}". It is attached directly to the message turn for full preview and zoom.`,
            },
            null,
            2,
          )
          break
        }

        case 'browser_navigate': {
          const browser = this.getBrowser?.()
          if (!browser) throw new Error('Built-in browser window is unavailable')
          if (typeof args.url !== 'string' || !args.url.trim()) throw new Error('url is required')
          const normalized = normalizeBrowserAddress(args.url)
          if (mode === 'agent' && !isLocalBrowserAddress(normalized)) {
            const decision = await this.approveToolStep(
              conversationId,
              turn,
              step,
              `[Browser Navigate] ${normalized}`,
              'powershell',
              workspaceRoot || process.cwd(),
              false,
              signal,
            )
            if (!decision.approved) {
              if (signal.aborted) return 'Generation cancelled by user.'
              this.emitEvent({ type: 'activity', id: activityId, conversationId, status: 'error', label: 'Denied browser_navigate' })
              return `User denied approval to open ${normalized}.`
            }
          }
          if (browser.getControlMode() === 'user') {
            this.emitEvent({ type: 'activity', id: activityId, conversationId, status: 'running', label: 'Paused: user took browser control', detail: 'Click Hand back to agent in the browser to continue.' })
          }
          const result = await browser.navigateAndWait(normalized, signal)
          output = JSON.stringify(result, null, 2)
          break
        }

        case 'browser_inspect': {
          const browser = this.getBrowser?.()
          if (!browser) throw new Error('Built-in browser window is unavailable')
          output = await browser.inspectDom(
            {
              selector: typeof args.selector === 'string' ? args.selector : undefined,
              maxChars: typeof args.maxChars === 'number' ? args.maxChars : 6000,
            },
            signal,
          )
          break
        }

        case 'browser_control': {
          const browser = this.getBrowser?.()
          if (!browser) throw new Error('Built-in browser window is unavailable')
          const validActions = new Set<BrowserControlAction>([
            'click',
            'click_at',
            'double_click',
            'right_click',
            'hover',
            'move',
            'type',
            'select',
            'scroll',
            'press',
            'drag',
            'back',
            'forward',
            'reload',
            'wait',
            'evaluate',
          ])
          const action = typeof args.action === 'string' && validActions.has(args.action as BrowserControlAction)
            ? (args.action as BrowserControlAction)
            : undefined
          if (!action) throw new Error('Valid browser action is required')
          const pageUrl = browser.state().url
          const isExternal = Boolean(pageUrl && !isLocalBrowserAddress(pageUrl))
          const needsApproval =
            !unrestricted &&
            (action === 'evaluate'
              ? (mode === 'agent' || isExternal)
              : mode === 'agent' && !['scroll', 'wait', 'move', 'hover', 'back', 'forward', 'reload'].includes(action))
          if (needsApproval) {
            const summary =
              action === 'evaluate'
                ? `[Browser Custom Script] ${String(args.script || '').slice(0, 180)}`
                : `[Browser ${action}] ${String(args.selector || args.text || args.value || (typeof args.x === 'number' && typeof args.y === 'number' ? `${args.x},${args.y}` : pageUrl || 'current page'))}`
            const decision = await this.approveToolStep(
              conversationId,
              turn,
              step,
              summary,
              'powershell',
              workspaceRoot || process.cwd(),
              action === 'evaluate' && isExternal,
              signal,
            )
            if (!decision.approved) {
              if (signal.aborted) return 'Generation cancelled by user.'
              this.emitEvent({ type: 'activity', id: activityId, conversationId, status: 'error', label: `Denied browser_${action}` })
              return `User denied approval for browser ${action}.`
            }
          }
          if (browser.getControlMode() === 'user') {
            this.emitEvent({ type: 'activity', id: activityId, conversationId, status: 'running', label: 'Paused: user took browser control', detail: 'Click Hand back to agent in the browser to continue.' })
          }
          output = await browser.performAction(
            {
              action,
              selector: typeof args.selector === 'string' ? args.selector : undefined,
              text: typeof args.text === 'string' ? args.text : undefined,
              x: typeof args.x === 'number' ? args.x : undefined,
              y: typeof args.y === 'number' ? args.y : undefined,
              toX: typeof args.toX === 'number' ? args.toX : undefined,
              toY: typeof args.toY === 'number' ? args.toY : undefined,
              toSelector: typeof args.toSelector === 'string' ? args.toSelector : undefined,
              value: typeof args.value === 'string' ? args.value : undefined,
              clear: typeof args.clear === 'boolean' ? args.clear : undefined,
              submit: typeof args.submit === 'boolean' ? args.submit : undefined,
              amount: typeof args.amount === 'number' ? args.amount : undefined,
              script: typeof args.script === 'string' ? args.script : undefined,
              direction:
                args.direction === 'up' ||
                args.direction === 'down' ||
                args.direction === 'left' ||
                args.direction === 'right' ||
                args.direction === 'top' ||
                args.direction === 'bottom'
                  ? args.direction
                  : undefined,
              waitMs: typeof args.waitMs === 'number' ? args.waitMs : undefined,
            },
            signal,
          )
          break
        }

        case 'browser_screenshot': {
          const browser = this.getBrowser?.()
          if (!browser) throw new Error('Built-in browser window is unavailable')
          const snap = await browser.captureForAgent(signal)
          const imgId = randomUUID()
          turn.attachImage(
            {
              id: imgId,
              name: `Browser screenshot (${snap.title || snap.url || 'page'}).png`.slice(0, 120),
              mimeType: snap.mimeType,
              size: snap.bytes.length,
            },
            snap.bytes,
          )
          onToolImage?.({ mimeType: snap.mimeType, base64Data: snap.bytes.toString('base64') })
          output = JSON.stringify({ url: snap.url, title: snap.title, mimeType: snap.mimeType, sizeBytes: snap.bytes.length }, null, 2)
          break
        }

        case 'computer_control': {
          const compCtrl = this.getComputerControl?.()
          const action = typeof args.action === 'string' ? args.action : 'screenshot'
          const x = typeof args.x === 'number' ? args.x : undefined
          const y = typeof args.y === 'number' ? args.y : undefined
          const text = typeof args.text === 'string' ? args.text : undefined
          const key = typeof args.key === 'string' ? args.key : undefined
          const keys = Array.isArray(args.keys) ? args.keys.map(String) : undefined
          const clicks = typeof args.clicks === 'number' ? args.clicks : -5
          const windowTitle = typeof args.windowTitle === 'string' ? args.windowTitle : undefined
          const appTarget = typeof args.app === 'string' ? args.app : undefined

          if (windowTitle && (action === 'type' || action === 'click' || action === 'press' || action === 'hotkey')) {
            await compCtrl?.focusWindow(windowTitle)
          }

          if (action === 'screenshot') {
            if (compCtrl) {
              try {
                compCtrl.showOverlay('Scanning desktop screen...')
                const capture = await compCtrl.takeScreenshot()
                const imgId = randomUUID()
                turn.attachImage(
                  {
                    id: imgId,
                    name: `Desktop screenshot (${capture.width}x${capture.height}).jpg`,
                    mimeType: capture.mimeType,
                    size: capture.bytes.length,
                  },
                  capture.bytes,
                )
                onToolImage?.({ mimeType: capture.mimeType, base64Data: capture.bytes.toString('base64') })
                output = JSON.stringify({
                  ok: true,
                  action: 'screenshot',
                  width: capture.width,
                  height: capture.height,
                  message: 'Desktop screenshot captured and attached to your vision prompt. Inspect open windows, taskbars, and coordinates before acting.',
                }, null, 2)
              } catch (err) {
                output = JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) })
              }
            } else {
              output = JSON.stringify({ ok: false, error: 'Computer control manager unavailable' })
            }
            break
          }

          if (action === 'focus_window') {
            if (!windowTitle) throw new Error('windowTitle parameter is required for action="focus_window"')
            compCtrl?.showOverlay(`Focusing window "${windowTitle}"...`)
            const res = compCtrl ? await compCtrl.focusWindow(windowTitle) : { ok: false, message: 'Manager unavailable' }
            output = JSON.stringify(res, null, 2)
            break
          }

          if (action === 'launch_app') {
            if (!appTarget) throw new Error('app parameter is required for action="launch_app"')
            compCtrl?.showOverlay(`Launching ${appTarget}...`)
            const res = compCtrl ? await compCtrl.launchApp(appTarget) : { ok: false, message: 'Manager unavailable' }
            output = JSON.stringify(res, null, 2)
            break
          }

          if (action === 'list_windows') {
            compCtrl?.showOverlay('Listing open windows...')
            const windows = compCtrl ? await compCtrl.listWindows() : []
            output = JSON.stringify({ ok: true, count: windows.length, windows }, null, 2)
            break
          }

          const scriptLines: string[] = []
          if (action === 'click') {
            compCtrl?.showOverlay(`Clicking at (${x ?? 'cursor'}, ${y ?? ''})`, x, y, true)
            if (x !== undefined && y !== undefined) {
              scriptLines.push(`pyautogui.click(${x}, ${y})`)
              scriptLines.push(`print(json.dumps({'ok': True, 'action': 'click', 'x': ${x}, 'y': ${y}}))`)
            } else {
              scriptLines.push('pyautogui.click()')
              scriptLines.push("pos = pyautogui.position()")
              scriptLines.push("print(json.dumps({'ok': True, 'action': 'click', 'x': pos.x, 'y': pos.y}))")
            }
          } else if (action === 'double_click') {
            compCtrl?.showOverlay(`Double clicking (${x ?? 'cursor'}, ${y ?? ''})`, x, y, true)
            if (x !== undefined && y !== undefined) {
              scriptLines.push(`pyautogui.doubleClick(${x}, ${y})`)
              scriptLines.push(`print(json.dumps({'ok': True, 'action': 'double_click', 'x': ${x}, 'y': ${y}}))`)
            } else {
              scriptLines.push('pyautogui.doubleClick()')
              scriptLines.push("print(json.dumps({'ok': True, 'action': 'double_click'}))")
            }
          } else if (action === 'right_click') {
            compCtrl?.showOverlay(`Right clicking (${x ?? 'cursor'}, ${y ?? ''})`, x, y, true)
            if (x !== undefined && y !== undefined) {
              scriptLines.push(`pyautogui.rightClick(${x}, ${y})`)
              scriptLines.push(`print(json.dumps({'ok': True, 'action': 'right_click', 'x': ${x}, 'y': ${y}}))`)
            } else {
              scriptLines.push('pyautogui.rightClick()')
              scriptLines.push("print(json.dumps({'ok': True, 'action': 'right_click'}))")
            }
          } else if (action === 'move') {
            const targetX = x ?? 0
            const targetY = y ?? 0
            compCtrl?.showOverlay(`Moving cursor to (${targetX}, ${targetY})`, targetX, targetY)
            scriptLines.push(`pyautogui.moveTo(${targetX}, ${targetY}, duration=0.15)`)
            scriptLines.push(`print(json.dumps({'ok': True, 'action': 'move', 'x': ${targetX}, 'y': ${targetY}}))`)
          } else if (action === 'type') {
            const safeText = text ?? ''
            compCtrl?.showOverlay(`Typing "${safeText.slice(0, 24)}..."`)
            if (safeText.includes('\\n') || /[^\\x20-\\x7E]/.test(safeText) || safeText.length > 25) {
              scriptLines.push(`import subprocess`)
              scriptLines.push(`txt = ${JSON.stringify(safeText)}`)
              scriptLines.push(`p = subprocess.Popen(['powershell', '-NoProfile', '-Command', '$input | Set-Clipboard'], stdin=subprocess.PIPE)`)
              scriptLines.push(`p.communicate(input=txt.encode('utf-8'))`)
              scriptLines.push(`pyautogui.hotkey('ctrl', 'v')`)
              scriptLines.push(`print(json.dumps({'ok': True, 'action': 'type', 'method': 'clipboard_paste', 'typed': txt[:40]}))`)
            } else {
              scriptLines.push(`pyautogui.typewrite(${JSON.stringify(safeText)}, interval=0.01)`)
              scriptLines.push(`print(json.dumps({'ok': True, 'action': 'type', 'typed': ${JSON.stringify(safeText)}}))`)
            }
          } else if (action === 'press') {
            const safeKey = key ?? 'enter'
            compCtrl?.showOverlay(`Pressing [${safeKey}]`)
            scriptLines.push(`pyautogui.press(${JSON.stringify(safeKey)})`)
            scriptLines.push(`print(json.dumps({'ok': True, 'action': 'press', 'key': ${JSON.stringify(safeKey)}}))`)
          } else if (action === 'hotkey') {
            const safeKeys = keys ?? ['ctrl', 'c']
            compCtrl?.showOverlay(`Hotkey ${safeKeys.join('+')}`)
            scriptLines.push(`pyautogui.hotkey(*${JSON.stringify(safeKeys)})`)
            scriptLines.push(`print(json.dumps({'ok': True, 'action': 'hotkey', 'keys': ${JSON.stringify(safeKeys)}}))`)
          } else if (action === 'scroll') {
            compCtrl?.showOverlay(`Scrolling ${clicks}`)
            scriptLines.push(`pyautogui.scroll(${clicks})`)
            scriptLines.push(`print(json.dumps({'ok': True, 'action': 'scroll', 'clicks': ${clicks}}))`)
          } else {
            scriptLines.push('size = pyautogui.size()')
            scriptLines.push('pos = pyautogui.position()')
            scriptLines.push("print(json.dumps({'ok': True, 'action': 'get_mouse', 'width': size.width, 'height': size.height, 'x': pos.x, 'y': pos.y}))")
          }

          if (compCtrl && scriptLines.length > 0) {
            try {
              output = await compCtrl.executePyAutoGui(scriptLines)
            } catch (pyErr) {
              output = JSON.stringify({ ok: false, error: pyErr instanceof Error ? pyErr.message : String(pyErr) })
            }
          } else {
            output = JSON.stringify({ ok: true, action })
          }
          break
        }
    case 'browser_network': {
          const browser = this.getBrowser?.()
          if (!browser) throw new Error('Built-in browser window is unavailable')
          const action = typeof args.action === 'string' ? args.action : 'list'
          if (action === 'clear') {
            browser.clearNetRequests()
            output = JSON.stringify({ ok: true, action: 'clear' }, null, 2)
            break
          }
          if (action === 'save') {
            const savedPath = await browser.performAutoSave()
            output = JSON.stringify({
              ok: true,
              action: 'save',
              savedPath,
              count: browser.getNetRequests().length,
            }, null, 2)
            break
          }
          if (action === 'get') {
            const requestId = typeof args.requestId === 'string' ? args.requestId.trim() : ''
            if (!requestId) throw new Error('requestId is required for action="get"')
            const req = browser.getNetRequests().find((r) => r.id === requestId)
            if (!req) throw new Error(`Request not found: ${requestId}`)
            const body = await browser.getNetBody(requestId, 'response')
            output = JSON.stringify({ ...req, responseBody: body }, null, 2)
            break
          }
          if (action === 'replay') {
            const requestId = typeof args.requestId === 'string' ? args.requestId.trim() : ''
            if (!requestId) throw new Error('requestId is required for action="replay"')
            const res = await browser.replayNetRequest(requestId)
            output = JSON.stringify(res, null, 2)
            break
          }
          if (action === 'latest') {
            const count = typeof args.count === 'number' && args.count > 0 ? Math.min(args.count, 20) : 5
            const recent = browser.getNetRequests().slice(-count)
            const populated = await Promise.all(
              recent.map(async (r) => {
                const body = await browser.getNetBody(r.id, 'response')
                return {
                  id: r.id,
                  method: r.method,
                  status: r.status,
                  statusText: r.statusText,
                  type: r.resourceType,
                  url: r.url,
                  durationMs: r.durationMs,
                  responseHeaders: r.responseHeaders,
                  responseBody: body || r.responseBody,
                  error: r.error,
                }
              }),
            )
            output = JSON.stringify({
              count: populated.length,
              autoSavePath: browser.getAutoSavePath(),
              latestRequests: populated,
            }, null, 2)
            break
          }
          const q = typeof args.filter === 'string' ? args.filter.trim().toLowerCase() : ''
          const list = browser
            .getNetRequests()
            .filter((r) => !q || r.url.toLowerCase().includes(q) || r.method.toLowerCase().includes(q) || String(r.status || '').includes(q))
            .slice(-60)
            .map((r) => ({
              id: r.id,
              method: r.method,
              status: r.status,
              type: r.resourceType,
              url: r.url,
              durationMs: r.durationMs,
              pending: r.pending,
              error: r.error,
            }))
          output = JSON.stringify({
            count: list.length,
            autoSavePath: browser.getAutoSavePath(),
            requests: list,
          }, null, 2)
          break
        }

        case 'run_command': {
          if (typeof args.command !== 'string' || !args.command.trim()) {
            throw new Error('command is required')
          }
          const shell: ShellKind = args.shell === 'cmd' ? 'cmd' : 'powershell'
          const cwd = resolveCommandCwd(workspaceRoot, args.cwd)
          const runInBackground = args.background === true
          let commandToRun = args.command.trim()
          step.cwd = cwd

          // Prevent redundant sleep/status-polling loops while a background task is active for this conversation
          const activeBgPids = Array.from(this.backgroundSteps.entries())
            .filter(([, entry]) => entry.conversationId === conversationId)
            .map(([pid]) => pid)
          const isPollingCommand =
            /\b(Start-Sleep|Wait-Process|Get-Process|timeout\s+\/t|Get-Content\b.*-Wait|Get-Content\b.*-Tail)\b/i.test(commandToRun) ||
            /^\s*sleep\b/i.test(commandToRun)
          if (activeBgPids.length > 0 && isPollingCommand) {
            step.status = 'complete'
            step.output = `Polling skipped — background PID(s) ${activeBgPids.join(', ')} are monitored automatically in the backend.`
            output = JSON.stringify({
              blockedPolling: true,
              activeBackgroundPids: activeBgPids,
              note: 'Background task is already monitored automatically by Lumas. Do not poll or sleep in a loop — stop calling tools now, give a brief update, and Lumas will silently resume this prompt on completion.',
            })
            break
          }

          let sensitivity = classifyCommandSensitivity(commandToRun, cwd, workspaceRoot)

          if (!unrestricted && (mode === 'agent' || sensitivity.sensitive)) {
            const decision = await this.approveToolStep(
              conversationId,
              turn,
              step,
              commandToRun,
              shell,
              cwd,
              sensitivity.sensitive,
              signal,
            )
            if (!decision.approved) {
              if (signal.aborted) return 'Generation cancelled by user.'
              this.turnStore.appendAuditLog({
                conversationId,
                actionType: 'run_command',
                commandOrTarget: commandToRun,
                shell,
                cwd,
                sensitive: sensitivity.sensitive,
                approved: false,
                detail: sensitivity.reasons.join('; '),
              })
              this.emitEvent({ type: 'activity', id: activityId, conversationId, status: 'error', label: 'Command denied by user' })
              return 'User denied approval for this command.'
            }
            if (decision.editedCommand && decision.editedCommand.trim()) {
              commandToRun = decision.editedCommand.trim()
              step.command = commandToRun
              sensitivity = classifyCommandSensitivity(commandToRun, cwd, workspaceRoot)
            }
          }

          const commandId = randomUUID()
          const result = await runShellCommand({
            command: commandToRun,
            shell,
            cwd,
            timeoutMs: commandTimeoutMs,
            background: runInBackground,
            signal,
            onOutput: (stream, text) => {
              if (step.background) {
                step.output = appendBoundedOutput(step.output, text)
              }
              turn.appendStepOutput(step.id, text)
              this.emitEvent({
                type: 'terminal',
                commandId,
                conversationId,
                messageId: turn.messageId,
                stepId: step.id,
                stream,
                text,
              })
            },
            onBackgroundExit: (code) => {
              if (this.voiceSessionEnded) return
              const stoppedByUser = Boolean(step.pid && this.stoppedBackgroundPids.delete(step.pid))
              if (step.pid) {
                this.backgroundSteps.delete(step.pid)
              }
              step.background = false
              step.exitCode = code
              step.status = !stoppedByUser && code === 0 ? 'complete' : 'error'
              step.output = appendBoundedOutput(step.output, `\n[Background process exited with code ${code ?? 'unknown'}]`)
              if (this.liveTurns.has(conversationId)) {
                turn.upsertStep({ ...step })
              }
              const savedMessage = this.turnStore.getMessages(conversationId).find(message => message.id === turn.messageId)
              if (savedMessage) {
                const savedSteps = [...(savedMessage.steps ?? [])]
                const savedIndex = savedSteps.findIndex(item => item.id === step.id)
                if (savedIndex >= 0) savedSteps[savedIndex] = { ...step }
                else savedSteps.push({ ...step })
                this.turnStore.saveMessage({ ...savedMessage, steps: savedSteps })
              }
              this.emitEvent({
                type: 'tool_step',
                conversationId,
                messageId: turn.messageId,
                step: { ...step },
              })
              const resultSummary = step.output?.trim().slice(-12_000) || '(The process produced no captured output.)'
              if (stoppedByUser) return
              const conversation = this.turnStore.getConversation(conversationId)
              const settings = this.db.getSettings()
              const providerId = conversation?.providerId || settings.defaultProviderId
              const modelId = conversation?.modelId || settings.defaultModelId
              if (providerId && modelId && conversation) {
                this.queueBackgroundFollowup(
                  {
                    conversationId,
                    providerId,
                    modelId,
                    mode: conversation.mode,
                    intelligence: conversation.intelligence,
                    attachments: [],
                    content: '',
                  },
                  turn.messageId,
                  [
                    `[Background task completed internally — do not mention receiving a new prompt; continue and wrap up your previous response naturally.]`,
                    `Command: ${commandToRun}`,
                    `Exit code: ${code ?? 'unknown'}`,
                    `Output:\n${resultSummary}`,
                  ].join('\n\n'),
                )
              }
            },
          })

          this.turnStore.appendAuditLog({
            conversationId,
            actionType: 'run_command',
            commandOrTarget: commandToRun,
            shell,
            cwd,
            sensitive: sensitivity.sensitive,
            approved: true,
            exitCode: result.exitCode,
            durationMs: result.durationMs,
            detail: result.background ? `background pid=${result.pid ?? 'unknown'}` : result.timedOut ? 'timedOut' : result.cancelled ? 'cancelled' : undefined,
          })

          step.exitCode = result.exitCode
          step.durationMs = result.durationMs
          step.background = result.background
          step.pid = result.pid
          step.urls = result.detectedUrls.length > 0 ? result.detectedUrls : undefined
          const cmdFailed = result.timedOut || result.cancelled || (typeof result.exitCode === 'number' && result.exitCode !== 0)
          step.status = cmdFailed ? 'error' : result.background ? 'running' : 'complete'
          if (!step.output) {
            step.output = [result.stdout, result.stderr].filter(Boolean).join('\n')
          }
          if (result.background && result.pid) {
            if (this.voiceSessionEnded) {
              killBackgroundPid(result.pid)
              return 'The voice call ended.'
            }
            this.backgroundSteps.set(result.pid, {
              conversationId,
              messageId: turn.messageId,
              step,
            })
          }

          output = JSON.stringify(
            {
              command: commandToRun,
              shell,
              cwd,
              background: result.background,
              runningInBackground: result.background,
              pid: result.pid,
              detectedUrls: result.detectedUrls,
              exitCode: result.exitCode,
              timedOut: result.timedOut,
              cancelled: result.cancelled,
              durationMs: result.durationMs,
              stdout: result.stdout,
              stderr: result.stderr,
              ...(result.background
                ? {
                    note: `Background task is now running (PID ${result.pid ?? 'unknown'}). Do NOT poll, sleep, or re-check logs/status — stop calling tools and tell the user it is running in the background while Lumas waits automatically for completion.`,
                  }
                : {}),
            },
            null,
            2,
          )
          break
        }

        case 'manage_providers': {
          const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : 'list'
          const findExistingProvider = () => {
            const all = this.db.listProviders()
            const pid = typeof args.providerId === 'string' ? args.providerId.trim() : typeof args.id === 'string' ? args.id.trim() : ''
            if (pid) return all.find(p => p.id === pid)
            const targetName = typeof args.name === 'string' ? args.name.trim().toLowerCase() : ''
            const targetKind = typeof args.kind === 'string' ? args.kind.trim().toLowerCase() : ''
            if (targetName) {
              const byName = all.find(p => p.name.toLowerCase() === targetName || p.id.toLowerCase() === targetName)
              if (byName) return byName
            }
            if (targetKind && targetKind !== 'custom') {
              return all.find(p => p.kind.toLowerCase() === targetKind || p.id === `preset-${targetKind}`)
            }
            return undefined
          }

          if (action === 'list') {
            const allModels = this.db.listModels()
            output = JSON.stringify(this.db.listProviders().map(provider => ({
              id: provider.id,
              name: provider.name,
              kind: provider.kind,
              baseUrl: provider.baseUrl,
              modelId: provider.modelId,
              enabled: provider.enabled,
              hasApiKey: provider.hasApiKey,
              models: provider.enabled
                ? allModels.filter(model => model.providerId === provider.id).map(model => ({ id: model.id, name: model.name }))
                : [],
            })), null, 2)
            break
          }

          if (action === 'delete') {
            const target = findExistingProvider()
            if (!target) throw new Error('Provider not found to delete.')
            this.db.deleteProvider(target.id)
            this.emitEvent({ type: 'providers_updated', providers: this.db.listProviders(), models: this.db.listModels() })
            output = JSON.stringify({ deleted: true, providerId: target.id, name: target.name }, null, 2)
            break
          }

          if (action === 'discover') {
            const existing = findExistingProvider()
            const decrypted = existing ? this.db.getDecryptedProvider(existing.id) : undefined
            const requestedKind = typeof args.kind === 'string' ? args.kind.trim().toLowerCase() : ''
            const kind = (decrypted?.record.kind ?? (PROVIDER_PRESETS.find(item => item.kind === requestedKind || item.label.toLowerCase() === requestedKind)?.kind || 'custom'))
            const baseUrlRaw = typeof args.baseUrl === 'string' && args.baseUrl.trim() ? args.baseUrl.trim() : decrypted?.record.baseUrl || ''
            if (!baseUrlRaw) throw new Error('Provider baseUrl or existing providerId is required for discovery.')
            const normalizedUrl = validateHttpUrl(composeProviderBaseUrl(kind, baseUrlRaw))
            const apiKey = typeof args.apiKey === 'string' && args.apiKey.trim() ? args.apiKey.trim() : decrypted?.apiKey
            const draft: DecryptedProvider = {
              record: {
                id: existing?.id || 'provider-preview',
                name: (typeof args.name === 'string' && args.name.trim()) || existing?.name || 'Custom Provider',
                kind,
                baseUrl: normalizedUrl,
                modelId: existing?.modelId || '',
                enabled: existing?.enabled ?? true,
                apiKeyCount: apiKey ? 1 : 0,
                hasApiKey: Boolean(apiKey),
                hasCustomHeaders: Boolean(decrypted?.record.hasCustomHeaders),
              },
              apiKey,
              apiKeys: apiKey ? [apiKey] : decrypted?.apiKeys ?? [],
              customHeaders: decrypted?.customHeaders ?? {},
            }
            const discovered = await discoverModelsForProvider(draft, AbortSignal.timeout(12_000))
            if (existing) {
              const nextModelId = existing.modelId || choosePreferredChatModelId(discovered) || ''
              this.db.saveProvider({
                id: existing.id,
                name: existing.name,
                kind: existing.kind,
                baseUrl: normalizedUrl,
                modelId: nextModelId,
                enabled: existing.enabled,
              }, discovered)
              this.emitEvent({ type: 'providers_updated', providers: this.db.listProviders(), models: this.db.listModels() })
            }
            const freeModels = discovered.filter(m => /:free\b|\(free\)/i.test(m.id)).map(m => m.id)
            output = JSON.stringify({
              ok: true,
              providerId: existing?.id,
              baseUrl: normalizedUrl,
              modelsCount: discovered.length,
              freeModels,
              modelIds: discovered.map(m => m.id),
            }, null, 2)
            break
          }

          if (action === 'enable' || action === 'update') {
            const target = findExistingProvider()
            if (!target) throw new Error('Matching provider not found to enable/update. Pass action="add" to create a new provider.')
            const decrypted = this.db.getDecryptedProvider(target.id)
            const nextName = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : target.name
            const nextBaseUrl = typeof args.baseUrl === 'string' && args.baseUrl.trim()
              ? validateHttpUrl(composeProviderBaseUrl(target.kind, args.baseUrl.trim()))
              : target.baseUrl
            const nextApiKey = typeof args.apiKey === 'string' && args.apiKey.trim() ? args.apiKey.trim() : undefined
            const nextEnabled = typeof args.enabled === 'boolean' ? args.enabled : true
            let nextModelId = typeof args.modelId === 'string' && args.modelId.trim() ? args.modelId.trim() : target.modelId

            const draft: DecryptedProvider = {
              record: {
                ...target,
                name: nextName,
                baseUrl: nextBaseUrl,
                modelId: nextModelId,
                enabled: nextEnabled,
              },
              apiKey: nextApiKey ?? decrypted?.apiKey,
              apiKeys: nextApiKey ? [nextApiKey] : decrypted?.apiKeys ?? [],
              customHeaders: decrypted?.customHeaders ?? {},
            }

            let discovered: Awaited<ReturnType<typeof discoverModelsForProvider>> | undefined
            let discoveryWarning: string | undefined
            try {
              discovered = await discoverModelsForProvider(draft, AbortSignal.timeout(10_000))
              if (discovered.length > 0 && !args.modelId) {
                nextModelId = choosePreferredChatModelId(discovered) || nextModelId
              }
            } catch (err) {
              discoveryWarning = err instanceof Error ? err.message : 'Model discovery failed.'
            }

            const saved = this.db.saveProvider({
              id: target.id,
              name: nextName,
              kind: target.kind,
              baseUrl: nextBaseUrl,
              modelId: nextModelId,
              apiKey: nextApiKey,
              enabled: nextEnabled,
            }, discovered)
            this.emitEvent({ type: 'providers_updated', providers: this.db.listProviders(), models: this.db.listModels() })
            const savedModels = this.db.listModels().filter(m => m.providerId === saved.id)
            output = JSON.stringify({
              updated: true,
              provider: { id: saved.id, name: saved.name, kind: saved.kind, baseUrl: saved.baseUrl, modelId: saved.modelId, enabled: saved.enabled },
              modelsCount: savedModels.length,
              modelIds: savedModels.map(m => m.id),
              warning: discoveryWarning,
            }, null, 2)
            break
          }

          if (action === 'remove_models' || action === 'set_models') {
            const target = findExistingProvider()
            if (!target) {
              throw new Error('Matching provider not found. Pass providerId or exact provider name.')
            }
            const currentModels = this.db.listModels().filter(model => model.providerId === target.id)
            if (currentModels.length === 0) {
              throw new Error(`Provider "${target.name}" has no saved models to modify.`)
            }
            const rawRequestedIds = [
              ...(Array.isArray(args.modelIds) ? args.modelIds.filter((item): item is string => typeof item === 'string') : []),
              ...(typeof args.modelId === 'string' && args.modelId.trim() ? [args.modelId] : []),
            ]
              .map(item => item.trim())
              .filter(Boolean)

            const resolveExactModelId = (candidate: string): string | undefined => {
              const exact = currentModels.find(model => model.id === candidate)
              if (exact) return exact.id
              const lower = candidate.toLowerCase()
              return currentModels.find(
                model => model.id.toLowerCase() === lower || model.name.toLowerCase() === lower,
              )?.id
            }

            let keepIds: string[]
            if (action === 'remove_models') {
              if (rawRequestedIds.length === 0) {
                throw new Error('Provide modelIds or modelId to remove.')
              }
              const toRemove = new Set(
                rawRequestedIds.map(resolveExactModelId).filter((id): id is string => Boolean(id)),
              )
              if (toRemove.size === 0) {
                throw new Error(`None of the requested models matched "${target.name}".`)
              }
              keepIds = currentModels.filter(model => !toRemove.has(model.id)).map(model => model.id)
            } else if (args.keepFreeOnly === true) {
              keepIds = currentModels.filter(model => isFreeModelEntry(model)).map(model => model.id)
              if (keepIds.length === 0) {
                throw new Error(`No free models (:free / (free)) were found on "${target.name}".`)
              }
            } else {
              if (rawRequestedIds.length === 0) {
                throw new Error('Provide modelIds or set keepFreeOnly=true for action="set_models".')
              }
              const matched = Array.from(
                new Set(rawRequestedIds.map(resolveExactModelId).filter((id): id is string => Boolean(id))),
              )
              if (matched.length === 0) {
                throw new Error(`None of the requested models matched "${target.name}".`)
              }
              keepIds = matched
            }

            const updated = this.db.setProviderModels(target.id, keepIds)
            this.emitEvent({ type: 'providers_updated', providers: this.db.listProviders(), models: this.db.listModels() })
            output = JSON.stringify({
              updated: true,
              provider: {
                id: updated.provider.id,
                name: updated.provider.name,
                kind: updated.provider.kind,
                modelId: updated.provider.modelId,
              },
              previousCount: currentModels.length,
              removedCount: currentModels.length - updated.models.length,
              modelsCount: updated.models.length,
              modelIds: updated.models.map(model => model.id),
            }, null, 2)
            break
          }

          if (action !== 'add') throw new Error('Action must be list, discover, add, enable, update, delete, remove_models, or set_models.')
          const name = typeof args.name === 'string' ? args.name.trim() : ''
          const baseUrlInput = typeof args.baseUrl === 'string' ? args.baseUrl.trim() : ''
          if (!name || !baseUrlInput) throw new Error('Provider name and base URL are required.')
          const requestedKind = typeof args.kind === 'string' ? args.kind.trim().toLowerCase() : ''
          const preset = PROVIDER_PRESETS.find(item => item.kind === requestedKind || item.label.toLowerCase() === requestedKind)
            ?? PROVIDER_PRESETS.find(item => item.label.toLowerCase() === name.toLowerCase())
          const kind = preset?.kind ?? 'custom'
          const apiKey = typeof args.apiKey === 'string' ? args.apiKey.trim() : ''
          const modelIdInput = typeof args.modelId === 'string' ? args.modelId.trim() : ''
          const normalizedBaseUrl = validateHttpUrl(composeProviderBaseUrl(kind, baseUrlInput))
          const existingSame = this.db.listProviders().find(p =>
            (p.name.toLowerCase() === name.toLowerCase() || (preset && p.id === `preset-${preset.kind}`)) &&
            p.baseUrl.replace(/\/+$/, '').toLowerCase() === normalizedBaseUrl.replace(/\/+$/, '').toLowerCase(),
          )
          const input: ProviderInput = {
            id: existingSame?.id,
            name,
            kind,
            baseUrl: normalizedBaseUrl,
            apiKey: apiKey || undefined,
            modelId: modelIdInput,
            enabled: typeof args.enabled === 'boolean' ? args.enabled : true,
          }
          const draft: DecryptedProvider = {
            record: {
              ...input,
              id: existingSame?.id || 'provider-preview',
              apiKeyCount: apiKey ? 1 : 0,
              hasApiKey: Boolean(apiKey),
              hasCustomHeaders: false,
            },
            apiKey: apiKey || undefined,
            apiKeys: apiKey ? [apiKey] : [],
            customHeaders: {},
          }
          let discovered: Awaited<ReturnType<typeof discoverModelsForProvider>> = []
          let catalogError: string | undefined
          try {
            discovered = await discoverModelsForProvider(draft, AbortSignal.timeout(12_000))
          } catch (error) {
            catalogError = error instanceof Error ? error.message : 'Model discovery failed.'
          }

          // Prioritize explicit modelId -> :free chat models -> preferred chat model -> extra chat candidates
          const freeChatIds = discovered
            .filter(m => /:free\b|\(free\)/i.test(m.id))
            .map(m => m.id)
          const preferredId = choosePreferredChatModelId(discovered)
          const candidates = Array.from(new Set([
            ...(modelIdInput ? [modelIdInput] : []),
            ...freeChatIds.slice(0, 3),
            ...(preferredId ? [preferredId] : []),
            ...discovered.slice(0, 4).map(m => m.id),
          ])).slice(0, 4)

          let selectedModelId = candidates[0] || ''
          let verifiedChat = false
          let lastCheckMessage = catalogError || 'No model was discovered.'

          for (const candidateModel of candidates) {
            const check = await testProviderChatEndpoint(draft, candidateModel)
            if (check.ok) {
              selectedModelId = candidateModel
              verifiedChat = true
              lastCheckMessage = check.message
              break
            }
            lastCheckMessage = check.message
          }

          // Only fail cleanly when BOTH discovery produced 0 models AND no explicit verified model works
          // (or endpoint/auth hard failed with no models). If catalog discovery succeeded (e.g. Numes/OpenRouter
          // returned models, even when test completion hit 402/503), save the provider + full catalog so the user
          // sees it on Providers screen and in the Models selector!
          if (!selectedModelId) {
            throw new Error(catalogError || 'No model was discovered and no modelId was supplied. Cannot verify or save provider.')
          }
          if (discovered.length === 0 && !verifiedChat) {
            throw new Error(`Provider verification failed. ${lastCheckMessage}`)
          }

          const saved = this.db.saveProvider({ ...input, modelId: selectedModelId }, discovered.length > 0 ? discovered : undefined)
          this.emitEvent({ type: 'providers_updated', providers: this.db.listProviders(), models: this.db.listModels() })
          output = JSON.stringify({
            added: true,
            verified: verifiedChat,
            warning: verifiedChat ? undefined : `Saved provider & ${discovered.length} discovered models, though chat probe reported: ${lastCheckMessage}`,
            provider: { id: saved.id, name: saved.name, kind: saved.kind, baseUrl: saved.baseUrl, modelId: saved.modelId, enabled: saved.enabled },
            modelsAdded: discovered.length || 1,
            freeModels: freeChatIds,
            modelIds: (discovered.length > 0 ? discovered.map(model => model.id) : [selectedModelId]),
            verifiedMessage: verifiedChat ? lastCheckMessage : undefined,
          }, null, 2)
          break
        }
        case 'manage_skills': {
          const action = typeof args.action === 'string' ? args.action : 'list'
          const current = this.db.getSettings().customSkills ?? []
          if (action === 'list') {
            output = JSON.stringify(
              current.map((s) => ({ id: s.id, name: s.name, description: s.description, enabled: s.enabled, sourceUrl: s.sourceUrl })),
              null,
              2,
            )
            break
          }
          if (action === 'install_from_url') {
            if (typeof args.url !== 'string' || !args.url.trim()) throw new Error('url is required for install_from_url')
            const fetched = await fetchSkillAndMcpFromUrl(args.url)
            let savedSkillRes = upsertSkillInDb(this.db, {
              ...fetched.skill,
              enabled: args.enabled !== false,
            })
            let mcpSummary: { name: string; status: string; tools: string[]; error?: string } | undefined
            if (fetched.mcpServer) {
              const savedMcp = upsertMcpServerInDb(this.db, fetched.mcpServer)
              savedSkillRes = { skill: savedSkillRes.skill, settings: savedMcp.settings }
              if (this.mcpManager) {
                const status = await this.mcpManager.refreshServer(savedMcp.server)
                mcpSummary = {
                  name: savedMcp.server.name,
                  status: status.status,
                  tools: status.tools.map((t) => t.namespacedName),
                  error: status.error,
                }
              }
            }
            this.emitEvent({ type: 'settings_updated', settings: savedSkillRes.settings })
            output = JSON.stringify({ installedSkill: savedSkillRes.skill, mcpServer: mcpSummary }, null, 2)
            break
          }
          if (action === 'install') {
            if (typeof args.name !== 'string' || typeof args.instructions !== 'string') {
              throw new Error('name and instructions are required for install')
            }
            const res = upsertSkillInDb(this.db, {
              name: args.name,
              description: typeof args.description === 'string' ? args.description : '',
              instructions: args.instructions,
              enabled: args.enabled !== false,
              sourceUrl: typeof args.url === 'string' ? args.url : undefined,
            })
            this.emitEvent({ type: 'settings_updated', settings: res.settings })
            output = JSON.stringify({ savedSkill: res.skill }, null, 2)
            break
          }
          const targetIdOrName = (typeof args.skillId === 'string' ? args.skillId : typeof args.name === 'string' ? args.name : '').trim().toLowerCase()
          if (!targetIdOrName) throw new Error('skillId or name is required')
          const found = current.find((s) => s.id.toLowerCase() === targetIdOrName || s.name.toLowerCase() === targetIdOrName)
          if (!found) throw new Error(`Skill not found: ${targetIdOrName}`)
          const updatedList =
            action === 'remove'
              ? current.filter((s) => s.id !== found.id)
              : current.map((s) => (s.id === found.id ? { ...s, enabled: action === 'enable' } : s))
          const nextSettings = this.db.saveSettings({ customSkills: updatedList })
          this.emitEvent({ type: 'settings_updated', settings: nextSettings })
          output = JSON.stringify({ action, skill: found.name, totalSkills: nextSettings.customSkills?.length ?? 0 }, null, 2)
          break
        }

        case 'manage_mcp_servers': {
          const action = typeof args.action === 'string' ? args.action : 'list'
          const current = this.db.getSettings().mcpServers ?? []
          if (action === 'list') {
            const statuses = this.mcpManager ? await this.mcpManager.ensureSynced(current) : []
            output = JSON.stringify(
              statuses.map((st) => ({
                id: st.id,
                name: st.name,
                enabled: st.enabled,
                status: st.status,
                error: st.error,
                tools: st.tools.map((t) => t.namespacedName),
              })),
              null,
              2,
            )
            break
          }
          if (action === 'add' || action === 'test') {
            const transport = args.transport === 'http' || (typeof args.url === 'string' && !args.command) ? 'http' : 'stdio'
            const name = (typeof args.name === 'string' && args.name.trim()) || (typeof args.command === 'string' ? args.command.trim() : 'mcp-server')
            const configDraft = {
              id: typeof args.id === 'string' ? args.id : undefined,
              name,
              transport: transport as 'stdio' | 'http',
              command: typeof args.command === 'string' ? args.command : undefined,
              args: Array.isArray(args.args) ? args.args.filter((a): a is string => typeof a === 'string') : undefined,
              env: args.env && typeof args.env === 'object' ? (args.env as Record<string, string>) : undefined,
              url: typeof args.url === 'string' ? args.url : undefined,
              headers: args.headers && typeof args.headers === 'object' ? (args.headers as Record<string, string>) : undefined,
              sourceUrl: typeof args.sourceUrl === 'string' ? args.sourceUrl : undefined,
              enabled: args.enabled !== false,
            }
            if (action === 'test') {
              const res = this.mcpManager
                ? await this.mcpManager.testTransient({ ...configDraft, id: configDraft.id || 'test-mcp', enabled: true })
                : { status: 'error', error: 'MCP manager unavailable', tools: [] }
              output = JSON.stringify(
                { status: res.status, error: res.error, tools: res.tools.map((t) => ({ name: t.name, description: t.description })) },
                null,
                2,
              )
              break
            }
            const { server, settings: nextSettings } = upsertMcpServerInDb(this.db, configDraft)
            const status = this.mcpManager ? await this.mcpManager.refreshServer(server) : undefined
            this.emitEvent({ type: 'settings_updated', settings: nextSettings })
            output = JSON.stringify(
              {
                configuredServer: server,
                connectionStatus: status?.status,
                error: status?.error,
                tools: status?.tools.map((t) => t.namespacedName) ?? [],
              },
              null,
              2,
            )
            break
          }
          const target = (typeof args.id === 'string' ? args.id : typeof args.name === 'string' ? args.name : '').trim().toLowerCase()
          if (!target) throw new Error('id or name is required')
          const found = current.find((s) => s.id.toLowerCase() === target || s.name.toLowerCase() === target)
          if (!found) throw new Error(`MCP server not found: ${target}`)
          const updatedList =
            action === 'remove'
              ? current.filter((s) => s.id !== found.id)
              : current.map((s) => (s.id === found.id ? { ...s, enabled: action === 'enable' } : s))
          const nextSettings = this.db.saveSettings({ mcpServers: updatedList })
          if (this.mcpManager) {
            await this.mcpManager.ensureSynced(nextSettings.mcpServers ?? [])
          }
          this.emitEvent({ type: 'settings_updated', settings: nextSettings })
          output = JSON.stringify({ action, server: found.name, totalMcpServers: nextSettings.mcpServers?.length ?? 0 }, null, 2)
          break
        }

        case 'manage_plugins': {
          const action = typeof args.action === 'string' ? args.action : 'list'
          const service = typeof args.service === 'string' ? args.service : undefined

          if (action === 'check_image_gen' || (action === 'check' && service === 'cloudflare')) {
            const cfAccounts = this.db.listPluginAccounts().filter(a => a.service === 'cloudflare')
            if (cfAccounts.length === 0) {
              output = JSON.stringify({
                hasCloudflarePlugin: false,
                canGenerateImages: false,
                message: 'No Cloudflare plugin account connected. You can connect Cloudflare in the Plugins tab by providing your Cloudflare API token. Cloudflare Workers AI offers 10,000 free Neurons daily to generate high-resolution FLUX.1 Schnell images.',
              }, null, 2)
              break
            }

            const targetAcc = cfAccounts.find(a => a.enabled) || cfAccounts[0]
            let token: string | undefined
            try {
              const credsRaw = this.db.readPluginCredentials(targetAcc.id)
              if (credsRaw) {
                const creds = JSON.parse(credsRaw) as { token?: string }
                token = creds.token
              }
            } catch {
              // unable to read
            }

            if (!token) {
              output = JSON.stringify({
                hasCloudflarePlugin: true,
                service: 'cloudflare',
                canGenerateImages: false,
                error: 'Could not decrypt or read Cloudflare API token.',
                message: 'Cloudflare plugin is present but credentials could not be read. Please reconnect the account in Plugins.',
              }, null, 2)
              break
            }

            // Step 1: Verify token & discover Account ID
            try {
              const accRes = await fetch('https://api.cloudflare.com/client/v4/accounts', {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(8000),
              })
              if (!accRes.ok) {
                output = JSON.stringify({
                  hasCloudflarePlugin: true,
                  service: 'cloudflare',
                  validToken: false,
                  status: accRes.status,
                  canGenerateImages: false,
                  message: `Cloudflare API returned HTTP ${accRes.status}. Your API token may be invalid, expired, or missing account permissions. Reconnect your token in Plugins.`,
                }, null, 2)
                break
              }

              const accData = (await accRes.json()) as { success: boolean; result?: Array<{ id: string; name?: string }> }
              const accountsList = accData.result || []
              if (!accData.success || accountsList.length === 0) {
                output = JSON.stringify({
                  hasCloudflarePlugin: true,
                  service: 'cloudflare',
                  validToken: false,
                  canGenerateImages: false,
                  message: 'No active Cloudflare accounts found for this token. Ensure the API token has Account:Read access.',
                }, null, 2)
                break
              }

              const cfAccount = accountsList[0]

              // Step 2: Check Workers AI permissions
              const aiTestRes = await fetch(`https://api.cloudflare.com/client/v4/accounts/${cfAccount.id}/ai/models/search?search=flux`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(8000),
              })

              if (aiTestRes.ok) {
                output = JSON.stringify({
                  success: true,
                  hasCloudflarePlugin: true,
                  service: 'cloudflare',
                  accountName: cfAccount.name || 'Cloudflare Account',
                  accountId: cfAccount.id,
                  workersAiPermission: true,
                  canGenerateImages: true,
                  model: '@cf/black-forest-labs/flux-1-schnell',
                  neuronsFreeDaily: 10000,
                  message: `Yes! Your Cloudflare plugin account "${targetAcc.label}" has active Workers AI permissions. It can be used directly for high-speed FLUX.1 Schnell image generation with 10,000 free Neurons/day.`,
                }, null, 2)
              } else {
                output = JSON.stringify({
                  success: false,
                  hasCloudflarePlugin: true,
                  service: 'cloudflare',
                  accountName: cfAccount.name,
                  accountId: cfAccount.id,
                  workersAiPermission: false,
                  canGenerateImages: false,
                  status: aiTestRes.status,
                  message: `Your Cloudflare token is connected, but returned HTTP ${aiTestRes.status} when accessing Workers AI. To enable image generation, ensure your Cloudflare API token includes "Workers AI: Read" and "Workers AI: Edit" permissions in the Cloudflare Dashboard.`,
                }, null, 2)
              }
            } catch (err: any) {
              output = JSON.stringify({
                hasCloudflarePlugin: true,
                service: 'cloudflare',
                canGenerateImages: false,
                error: err?.message || 'Network error verifying Cloudflare Workers AI',
              }, null, 2)
            }
            break
          }

          if (action === 'list' || action === 'accounts') {
            const allAccounts = this.db.listPluginAccounts()
            const filtered = service ? allAccounts.filter(a => a.service === service) : allAccounts
            output = JSON.stringify({
              total: filtered.length,
              accounts: filtered.map(a => ({
                id: a.id,
                service: a.service,
                label: a.label,
                enabled: a.enabled,
              })),
            }, null, 2)
            break
          }

          if (action === 'check') {
            const accId = typeof args.accountId === 'string' ? args.accountId : undefined
            if (!accId) {
              const all = this.db.listPluginAccounts()
              const target = service ? all.find(a => a.service === service) : all[0]
              if (!target) throw new Error(`No connected account found${service ? ` for ${service}` : ''}`)
              await this.pluginAccounts.test(target.id)
              output = JSON.stringify({ success: true, testedAccount: target.label, service: target.service }, null, 2)
            } else {
              await this.pluginAccounts.test(accId)
              output = JSON.stringify({ success: true, testedAccountId: accId }, null, 2)
            }
            break
          }

          if (action === 'read') {
            output = await this.pluginAccounts.run(args, signal)
            break
          }

          throw new Error(`Unsupported manage_plugins action: ${action}`)
        }

        case 'read_plugin': {
          output = await this.pluginAccounts.run(args, signal)
          break
        }

        default: {
          if (call.name.startsWith('mcp__') && this.mcpManager?.resolveTool(call.name)) {
            if (mode === 'agent') {
              const decision = await this.approveToolStep(
                conversationId,
                turn,
                step,
                `[MCP Tool] ${call.name} ${JSON.stringify(args).slice(0, 240)}`,
                'powershell',
                workspaceRoot || process.cwd(),
                false,
                signal,
              )
              if (!decision.approved) {
                return `User denied approval to run MCP tool ${call.name}.`
              }
            }
            const mcpRes = await this.mcpManager.callTool(call.name, args)
            for (const img of mcpRes.images) {
              const buf = Buffer.from(img.base64Data, 'base64')
              if (buf.length > 0 && buf.length <= ATTACHMENT_LIMITS.perImage) {
                turn.attachImage({ id: randomUUID(), name: `${call.name}.png`, mimeType: img.mimeType, size: buf.length }, buf)
                onToolImage?.(img)
              }
            }
            output = mcpRes.text
            break
          }
          throw new Error(`Unknown tool: ${call.name}`)
        }
      }

      if (call.name !== 'run_command') {
        step.durationMs = Date.now() - startedAt
        step.status = 'complete'
        step.output = truncateToolPreview(stepOutputOverride ?? output)
      }
      turn.upsertStep(step)

      this.emitEvent({
        type: 'activity',
        id: activityId,
        conversationId,
        status: step.status === 'error' ? 'error' : 'complete',
        label: step.status === 'error' ? `${call.name} failed` : `Completed ${call.name}`,
      })
      return output
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Tool execution error'
      step.durationMs = Date.now() - startedAt
      step.status = 'error'
      step.output = msg
      turn.upsertStep(step)
      this.emitEvent({
        type: 'activity',
        id: activityId,
        conversationId,
        status: 'error',
        label: `${call.name} failed`,
        detail: msg,
      })
      return `Tool error (${call.name}): ${msg}`
    }
  }
}
