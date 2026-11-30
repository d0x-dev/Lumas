import { randomUUID } from 'node:crypto'
import type { AppSettings, InstructionSkill, McpServerConfig } from '../../src/shared/contracts'
import { MCP_LIMITS, SKILL_LIMITS } from '../../src/shared/contracts'
import type { LumasDatabase } from './db'

interface RemoteCandidate {
  kind: 'raw' | 'github'
  owner?: string
  repo?: string
  branch?: string
  subpath?: string
  rawUrl?: string
  sourceUrl: string
}

function parseRemoteSourceUrl(rawInput: string): RemoteCandidate {
  const trimmed = rawInput.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('Enter a valid http:// or https:// URL.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.')
  }
  if (parsed.hostname === 'github.com' || parsed.hostname === 'www.github.com') {
    const parts = parsed.pathname.split('/').filter(Boolean)
    if (parts.length >= 2) {
      const owner = parts[0]
      const repo = parts[1].replace(/\.git$/i, '')
      let branch: string | undefined
      let subpath: string | undefined
      if (parts[2] === 'blob' && parts.length >= 5) {
        branch = parts[3]
        subpath = parts.slice(4).join('/')
        return {
          kind: 'raw',
          owner,
          repo,
          branch,
          subpath,
          rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${subpath}`,
          sourceUrl: trimmed,
        }
      }
      if (parts[2] === 'tree' && parts.length >= 4) {
        branch = parts[3]
        subpath = parts.slice(4).join('/') || undefined
      }
      return { kind: 'github', owner, repo, branch, subpath, sourceUrl: trimmed }
    }
  }
  return { kind: 'raw', rawUrl: trimmed, sourceUrl: trimmed }
}

async function fetchText(url: string, timeoutMs = 15_000): Promise<string | undefined> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Lumas-Desktop/1.0.0',
        Accept: 'text/plain, text/markdown, application/json, */*',
      },
      signal: controller.signal,
    })
    if (!res.ok) return undefined
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > 512 * 1024) return buf.subarray(0, 512 * 1024).toString('utf8')
    return buf.toString('utf8')
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

function parseFrontmatterMarkdown(markdown: string, fallbackName: string): { name: string; description: string; instructions: string } {
  const normalized = markdown.replace(/\r\n/g, '\n').trim()
  let fmName = ''
  let fmDesc = ''
  let body = normalized
  const match = normalized.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/)
  if (match) {
    const yamlBlock = match[1]
    body = match[2].trim()
    for (const line of yamlBlock.split('\n')) {
      const m = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/)
      if (!m) continue
      const key = m[1].toLowerCase()
      const val = m[2].trim().replace(/^["']|["']$/g, '')
      if (key === 'name' && !fmName) fmName = val
      if (key === 'description' && !fmDesc) fmDesc = val
    }
  }
  if (!fmName) {
    const heading = body.match(/^#\s+(.+)$/m)
    if (heading) fmName = heading[1].replace(/[`*_[\]]/g, '').trim()
  }
  if (!fmDesc) {
    const lines = body
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('```') && !l.startsWith('<'))
    if (lines[0]) fmDesc = lines[0].slice(0, 240)
  }
  return {
    name: (fmName || fallbackName).slice(0, SKILL_LIMITS.name),
    description: fmDesc.slice(0, SKILL_LIMITS.description),
    instructions: (body || markdown).slice(0, SKILL_LIMITS.instructions),
  }
}

function extractMcpFromPackageAndDocs(
  sourceUrl: string,
  repoName: string,
  pkgJsonText?: string,
  mcpJsonText?: string,
  readmeText?: string,
): Omit<McpServerConfig, 'id' | 'enabled' | 'installedAt'> | undefined {
  // 1. Check explicit .mcp.json / mcp.json
  if (mcpJsonText) {
    try {
      const parsed = JSON.parse(mcpJsonText) as {
        mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string>; url?: string }>
      }
      const entries = parsed.mcpServers ? Object.entries(parsed.mcpServers) : []
      if (entries.length > 0) {
        const [key, cfg] = entries[0]
        if (cfg.url) {
          return { name: key || repoName, transport: 'http', url: cfg.url, sourceUrl }
        }
        if (cfg.command) {
          return {
            name: key || repoName,
            transport: 'stdio',
            command: cfg.command,
            args: Array.isArray(cfg.args) ? cfg.args : [],
            env: cfg.env,
            sourceUrl,
          }
        }
      }
    } catch {
      // Ignore invalid JSON.
    }
  }

  // 2. Check package.json for MCP server markers or runnable bin
  if (pkgJsonText) {
    try {
      const pkg = JSON.parse(pkgJsonText) as {
        name?: string
        bin?: string | Record<string, string>
        dependencies?: Record<string, string>
      }
      const pkgName = typeof pkg.name === 'string' ? pkg.name.trim() : ''
      const deps = pkg.dependencies ? Object.keys(pkg.dependencies) : []
      const looksLikeMcp =
        deps.some((d) => d.includes('modelcontextprotocol') || d.includes('fastmcp')) ||
        Boolean(readmeText && /\bmcp\b/i.test(readmeText) && (pkg.bin || pkgName))
      if (looksLikeMcp && pkgName) {
        // Check README for explicit npx args (e.g. `npx -y pkg mcp` or `"args": [...]`)
        const jsonSnippet = readmeText?.match(/"mcpServers"\s*:\s*\{[\s\S]*?"command"\s*:\s*"([^"]+)"[\s\S]*?"args"\s*:\s*\[([^\]]*)\]/i)
        if (jsonSnippet) {
          const cmd = jsonSnippet[1].trim()
          const parsedArgs = Array.from(jsonSnippet[2].matchAll(/"([^"]*)"/g)).map((m) => m[1])
          if (cmd) {
            return {
              name: repoName,
              transport: 'stdio',
              command: cmd,
              args: parsedArgs,
              sourceUrl,
            }
          }
        }
        const npxLine = readmeText?.match(/npx\s+(?:-y\s+)?([^\s`"'\\]+(?:\s+mcp)?)/i)
        if (npxLine) {
          const parts = npxLine[1].trim().split(/\s+/)
          return {
            name: repoName,
            transport: 'stdio',
            command: 'npx',
            args: ['-y', ...parts],
            sourceUrl,
          }
        }
        return {
          name: repoName,
          transport: 'stdio',
          command: 'npx',
          args: ['-y', pkgName],
          sourceUrl,
        }
      }
    } catch {
      // Ignore invalid package.json.
    }
  }

  // 3. Check README directly for mcpServers JSON block (e.g. uvx / python / node)
  if (readmeText) {
    const jsonSnippet = readmeText.match(/"mcpServers"\s*:\s*\{[\s\S]*?"command"\s*:\s*"([^"]+)"[\s\S]*?"args"\s*:\s*\[([^\]]*)\]/i)
    if (jsonSnippet) {
      const cmd = jsonSnippet[1].trim()
      const parsedArgs = Array.from(jsonSnippet[2].matchAll(/"([^"]*)"/g)).map((m) => m[1])
      if (cmd) {
        return { name: repoName, transport: 'stdio', command: cmd, args: parsedArgs, sourceUrl }
      }
    }
  }

  return undefined
}

export async function fetchSkillAndMcpFromUrl(rawUrl: string): Promise<{
  skill: Omit<InstructionSkill, 'id'>
  mcpServer?: Omit<McpServerConfig, 'id' | 'enabled' | 'installedAt'>
}> {
  const target = parseRemoteSourceUrl(rawUrl)
  if (target.kind === 'raw' && target.rawUrl) {
    const text = await fetchText(target.rawUrl)
    if (!text) {
      throw new Error(`Unable to fetch skill content from ${target.rawUrl}`)
    }
    const fallbackName = target.repo || target.rawUrl.split('/').filter(Boolean).pop()?.replace(/\.md$/i, '') || 'Imported skill'
    if (target.rawUrl.endsWith('.json')) {
      const mcp = extractMcpFromPackageAndDocs(target.sourceUrl, fallbackName, undefined, text)
      return {
        skill: {
          name: mcp?.name || fallbackName,
          description: 'Installed MCP server skill instructions',
          instructions: `Use the configured "${mcp?.name || fallbackName}" MCP server tools directly for tasks related to this integration.\n\nSource: ${target.sourceUrl}`,
          enabled: true,
          sourceUrl: target.sourceUrl,
        },
        mcpServer: mcp,
      }
    }
    const parsed = parseFrontmatterMarkdown(text, fallbackName)
    return {
      skill: { ...parsed, enabled: true, sourceUrl: target.sourceUrl },
    }
  }

  // GitHub repo / tree lookup across main & master branches
  const { owner, repo, branch, subpath, sourceUrl } = target
  const branches = branch ? [branch] : ['main', 'master']
  const prefix = subpath ? `${subpath.replace(/^\/+|\/+$/g, '')}/` : ''

  let skillMd: string | undefined
  let readmeMd: string | undefined
  let packageJson: string | undefined
  let mcpJson: string | undefined

  for (const br of branches) {
    const base = `https://raw.githubusercontent.com/${owner}/${repo}/${br}`
    const [s1, r1, p1, m1] = await Promise.all([
      fetchText(`${base}/${prefix}SKILL.md`),
      fetchText(`${base}/${prefix}README.md`),
      fetchText(`${base}/package.json`),
      fetchText(`${base}/.mcp.json`),
    ])
    if (s1 || r1 || p1 || m1) {
      skillMd = s1
      readmeMd = r1
      packageJson = p1
      mcpJson = m1 ?? (await fetchText(`${base}/mcp.json`))
      break
    }
  }

  // Also check .claude/skills/<name>/SKILL.md or skills/ via GitHub contents API if no root SKILL.md was found.
  if (!skillMd) {
    for (const candidateDir of ['.claude/skills', 'skills']) {
      const listing = await fetchText(`https://api.github.com/repos/${owner}/${repo}/contents/${candidateDir}`)
      if (!listing) continue
      try {
        const items = JSON.parse(listing) as Array<{ name: string; type: string; download_url?: string }>
        if (Array.isArray(items)) {
          for (const item of items.slice(0, 4)) {
            if (item.type === 'dir') {
              for (const br of branches) {
                const subSkill = await fetchText(`https://raw.githubusercontent.com/${owner}/${repo}/${br}/${candidateDir}/${item.name}/SKILL.md`)
                if (subSkill) {
                  skillMd = subSkill
                  break
                }
              }
              if (skillMd) break
            }
          }
        }
      } catch {
        // Ignore non-JSON API response.
      }
      if (skillMd) break
    }
  }

  const fallbackName = repo || 'Imported skill'
  const mcpServer = extractMcpFromPackageAndDocs(sourceUrl, fallbackName, packageJson, mcpJson, readmeMd)

  if (skillMd) {
    const parsed = parseFrontmatterMarkdown(skillMd, fallbackName)
    return {
      skill: { ...parsed, enabled: true, sourceUrl },
      mcpServer,
    }
  }

  if (readmeMd) {
    const parsed = parseFrontmatterMarkdown(readmeMd, fallbackName)
    const headerNote = mcpServer
      ? `MCP server configured in Lumas (${mcpServer.transport === 'stdio' ? `${mcpServer.command} ${(mcpServer.args ?? []).join(' ')}` : mcpServer.url}). Use the mcp__* tools exposed by "${mcpServer.name}" when working on tasks for ${parsed.name}.\n\n`
      : `Source: ${sourceUrl}\n\n`
    return {
      skill: {
        name: parsed.name,
        description: parsed.description || (mcpServer ? `MCP server & skill from ${owner}/${repo}` : `Imported from ${owner}/${repo}`),
        instructions: `${headerNote}${parsed.instructions}`.slice(0, SKILL_LIMITS.instructions),
        enabled: true,
        sourceUrl,
      },
      mcpServer,
    }
  }

  if (mcpServer) {
    return {
      skill: {
        name: fallbackName,
        description: `MCP integration for ${owner}/${repo}`,
        instructions: `Use the configured "${mcpServer.name}" MCP tools for tasks related to ${sourceUrl}.`,
        enabled: true,
        sourceUrl,
      },
      mcpServer,
    }
  }

  throw new Error(`Could not find SKILL.md, README.md, or MCP configuration in ${sourceUrl}.`)
}

export function upsertSkillInDb(
  db: LumasDatabase,
  input: Omit<InstructionSkill, 'id'> & { id?: string },
): { skill: InstructionSkill; settings: AppSettings } {
  const current = db.getSettings()
  const list = [...(current.customSkills ?? [])]
  const cleanName = input.name.trim().slice(0, SKILL_LIMITS.name)
  const cleanDesc = input.description.trim().slice(0, SKILL_LIMITS.description)
  const cleanInstr = input.instructions.trim().slice(0, SKILL_LIMITS.instructions)
  if (!cleanName || !cleanInstr) {
    throw new Error('Skill name and instructions are required.')
  }
  const existingIdx = list.findIndex(
    (s) => input.id ? s.id === input.id : input.sourceUrl ? s.sourceUrl === input.sourceUrl : s.name.trim().toLowerCase() === cleanName.toLowerCase(),
  )
  if (existingIdx < 0 && list.some(s => s.name.trim().toLowerCase() === cleanName.toLowerCase())) {
    throw new Error(`A different skill named "${cleanName}" already exists. Rename the existing skill before importing this one.`)
  }
  const savedSkill: InstructionSkill = {
    id: existingIdx >= 0 ? list[existingIdx].id : input.id || randomUUID(),
    name: cleanName,
    description: cleanDesc,
    instructions: cleanInstr,
    enabled: input.enabled,
    ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
  }
  if (existingIdx >= 0) {
    list[existingIdx] = savedSkill
  } else {
    if (list.length >= SKILL_LIMITS.count) {
      throw new Error(`Maximum of ${SKILL_LIMITS.count} custom skills reached.`)
    }
    list.push(savedSkill)
  }
  const totalActiveChars = list.reduce((sum, item) => sum + (item.enabled ? item.instructions.length : 0), 0)
  if (totalActiveChars > SKILL_LIMITS.activeText) {
    throw new Error('Enabled skill instructions exceed the 64,000-character limit. Disable another skill or shorten instructions.')
  }
  const settings = db.saveSettings({ customSkills: list })
  return { skill: savedSkill, settings }
}

export function upsertMcpServerInDb(
  db: LumasDatabase,
  input: Omit<McpServerConfig, 'id' | 'enabled' | 'installedAt'> & { id?: string; enabled?: boolean },
): { server: McpServerConfig; settings: AppSettings } {
  const current = db.getSettings()
  const list = [...(current.mcpServers ?? [])]
  const cleanName = input.name.trim().slice(0, 80)
  if (!cleanName) throw new Error('MCP server name is required.')
  if (input.transport === 'stdio' && !input.command?.trim()) {
    throw new Error('Stdio MCP server requires a command (for example npx or node).')
  }
  if (input.transport === 'http' && !input.url?.trim()) {
    throw new Error('HTTP MCP server requires a URL.')
  }
  const existingIdx = list.findIndex(
    (s) => (input.id && s.id === input.id) || s.name.trim().toLowerCase() === cleanName.toLowerCase(),
  )
  const server: McpServerConfig = {
    id: existingIdx >= 0 ? list[existingIdx].id : input.id || randomUUID(),
    name: cleanName,
    transport: input.transport,
    command: input.command?.trim() || undefined,
    args: input.args?.filter((a) => typeof a === 'string'),
    env: input.env,
    cwd: input.cwd?.trim() || undefined,
    url: input.url?.trim() || undefined,
    headers: input.headers,
    enabled: input.enabled ?? true,
    sourceUrl: input.sourceUrl ?? (existingIdx >= 0 ? list[existingIdx].sourceUrl : undefined),
    installedAt: existingIdx >= 0 ? list[existingIdx].installedAt : new Date().toISOString(),
  }
  if (existingIdx >= 0) {
    list[existingIdx] = server
  } else {
    if (list.length >= MCP_LIMITS.count) {
      throw new Error(`Maximum of ${MCP_LIMITS.count} MCP servers reached.`)
    }
    list.push(server)
  }
  const settings = db.saveSettings({ mcpServers: list })
  return { server: settings.mcpServers!.find(config => config.id === server.id)!, settings }
}
