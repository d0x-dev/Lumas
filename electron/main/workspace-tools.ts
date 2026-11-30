import { execFile } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { inflateRawSync, inflateSync } from 'node:zlib'
import type { PreparedAttachment } from './attachments'

const execFileAsync = promisify(execFile)

const DEFAULT_EXCLUDED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'release',
  '.next',
  'build',
  'coverage',
  '.vite',
])

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.jsonc',
  '.xml',
  '.csv',
  '.tsv',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.env',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.java',
  '.kt',
  '.rs',
  '.go',
  '.cs',
  '.html',
  '.css',
  '.scss',
  '.sql',
  '.ps1',
  '.bat',
  '.cmd',
  '.sh',
])

const MAX_READ_BYTES = 64 * 1024
const MAX_WRITE_BYTES = 512 * 1024
const MAX_ATTACHMENT_BYTES = 64 * 1024

function normalizeForComparison(filePath: string): string {
  return process.platform === 'win32' ? filePath.toLowerCase() : filePath
}

function isInsideRoot(rootRealPath: string, targetPath: string): boolean {
  const rel = relative(normalizeForComparison(rootRealPath), normalizeForComparison(targetPath))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Resolves a user/model-supplied path. In restricted modes (default), enforces strict containment
 * within the configured workspace directory and rejects traversal (".."), cross-drive, or symlink escapes.
 * When `allowOutsideWorkspace` is true (Full access mode), resolves any local filesystem path unrestricted.
 */
export function resolveWorkspacePath(
  workspaceRoot: string | undefined,
  targetPath = '.',
  allowOutsideWorkspace = false,
): string {
  if (allowOutsideWorkspace) {
    const baseRoot =
      workspaceRoot && workspaceRoot.trim() && existsSync(workspaceRoot)
        ? realpathSync(workspaceRoot)
        : os.homedir()
    return isAbsolute(targetPath) ? resolve(targetPath) : resolve(baseRoot, targetPath)
  }

  if (!workspaceRoot || !workspaceRoot.trim()) {
    throw new Error('No workspace directory is configured. Ask the user to select a project folder first.')
  }
  const rootStat = statSync(workspaceRoot, { throwIfNoEntry: false })
  if (!rootStat || !rootStat.isDirectory()) {
    throw new Error(`Configured workspace does not exist or is not a directory: ${workspaceRoot}`)
  }

  const rootReal = realpathSync(workspaceRoot)
  const candidate = isAbsolute(targetPath) ? resolve(targetPath) : resolve(rootReal, targetPath)

  if (!isInsideRoot(rootReal, candidate)) {
    throw new Error(`Access denied: path "${targetPath}" escapes the configured workspace`)
  }

  // Check nearest existing ancestor via realpathSync to prevent symlink escape.
  let probe = candidate
  while (!existsSync(probe)) {
    const parent = dirname(probe)
    if (parent === probe) break
    probe = parent
  }
  if (existsSync(probe)) {
    const probeReal = realpathSync(probe)
    if (!isInsideRoot(rootReal, probeReal)) {
      throw new Error(`Access denied: resolved symlink path escapes the configured workspace`)
    }
  }

  return candidate
}

function loadIgnoredNames(workspaceRoot: string): Set<string> {
  const ignored = new Set(DEFAULT_EXCLUDED_DIRS)
  const gitignorePath = join(workspaceRoot, '.gitignore')
  if (!existsSync(gitignorePath)) return ignored
  try {
    const raw = readFileSync(gitignorePath, 'utf8')
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim().replace(/^\/+|\/+$/g, '')
      if (!line || line.startsWith('#') || line.startsWith('!')) continue
      if (!line.includes('/') && !line.includes('*')) {
        ignored.add(line)
      }
    }
  } catch {
    // Ignore unreadable .gitignore
  }
  return ignored
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLength = Math.min(buf.length, 4096)
  for (let i = 0; i < sampleLength; i++) {
    if (buf[i] === 0) return true
  }
  return false
}

export function listDirectoryTool(
  workspaceRoot: string | undefined,
  targetPath = '.',
  depth = 2,
  allowOutsideWorkspace = false,
): string {
  const startDir = resolveWorkspacePath(workspaceRoot, targetPath, allowOutsideWorkspace)
  const root = allowOutsideWorkspace && !(workspaceRoot && workspaceRoot.trim())
    ? startDir
    : resolveWorkspacePath(workspaceRoot, '.', allowOutsideWorkspace)
  const stat = statSync(startDir, { throwIfNoEntry: false })
  if (!stat || !stat.isDirectory()) {
    throw new Error(`Not a directory: ${targetPath}`)
  }

  const ignored = loadIgnoredNames(root)
  const maxDepth = Math.max(1, Math.min(4, depth))
  const lines: string[] = []
  const maxEntries = 250

  const walk = (dir: string, currentDepth: number, prefix: string) => {
    if (lines.length >= maxEntries) return
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })

    for (const entry of entries) {
      if (lines.length >= maxEntries) {
        lines.push('... (listing truncated at 250 entries)')
        return
      }
      if (ignored.has(entry.name)) continue
      const fullPath = join(dir, entry.name)
      const relPath = relative(root, fullPath).replace(/\\/g, '/') || entry.name
      if (entry.isDirectory()) {
        lines.push(`${prefix}${relPath}/`)
        if (currentDepth < maxDepth) {
          walk(fullPath, currentDepth + 1, `${prefix}  `)
        }
      } else {
        const size = statSync(fullPath, { throwIfNoEntry: false })?.size ?? 0
        lines.push(`${prefix}${relPath} (${size} B)`)
      }
    }
  }

  walk(startDir, 1, '')
  return lines.length > 0 ? lines.join('\n') : '(empty directory)'
}

export function readFileTool(
  workspaceRoot: string | undefined,
  targetPath: string,
  startLine = 1,
  endLine?: number,
  allowOutsideWorkspace = false,
): string {
  const filePath = resolveWorkspacePath(workspaceRoot, targetPath, allowOutsideWorkspace)
  const stat = statSync(filePath, { throwIfNoEntry: false })
  if (!stat || !stat.isFile()) {
    throw new Error(`File not found: ${targetPath}`)
  }
  const buffer = readFileSync(filePath)
  if (isBinaryBuffer(buffer)) {
    throw new Error(`Cannot read binary file as text: ${targetPath} (${stat.size} bytes)`)
  }
  const text = buffer.subarray(0, MAX_READ_BYTES).toString('utf8')
  const truncatedBytes = buffer.length > MAX_READ_BYTES
  const allLines = text.split(/\r?\n/)
  const from = Math.max(1, startLine)
  const to = Math.min(allLines.length, endLine ?? from + 299)
  const slice = allLines.slice(from - 1, to)
  const numbered = slice.map((line, i) => `${from + i}: ${line}`).join('\n')
  const header = `File: ${targetPath} (lines ${from}-${to} of ${allLines.length}${truncatedBytes ? ', truncated at 64KB' : ''})`
  return `${header}\n${numbered}`
}

export function searchFilesTool(
  workspaceRoot: string | undefined,
  query: string,
  maxResults = 50,
  allowOutsideWorkspace = false,
): string {
  const root = resolveWorkspacePath(workspaceRoot, '.', allowOutsideWorkspace)
  const ignored = loadIgnoredNames(root)
  const needle = query.trim().toLowerCase()
  const limit = Math.max(1, Math.min(100, maxResults))
  const matches: string[] = []

  const walk = (dir: string) => {
    if (matches.length >= limit) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (matches.length >= limit) return
      if (ignored.has(entry.name)) continue
      const fullPath = join(dir, entry.name)
      const rel = relative(root, fullPath).replace(/\\/g, '/')
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (!needle || rel.toLowerCase().includes(needle)) {
        matches.push(rel)
      }
    }
  }

  walk(root)
  return matches.length > 0 ? matches.join('\n') : `No files matched "${query}".`
}

export function searchTextTool(
  workspaceRoot: string | undefined,
  pattern: string,
  targetPath = '.',
  maxResults = 40,
  allowOutsideWorkspace = false,
): string {
  const startDir = resolveWorkspacePath(workspaceRoot, targetPath, allowOutsideWorkspace)
  const root = allowOutsideWorkspace && !(workspaceRoot && workspaceRoot.trim())
    ? startDir
    : resolveWorkspacePath(workspaceRoot, '.', allowOutsideWorkspace)
  const ignored = loadIgnoredNames(root)
  const limit = Math.max(1, Math.min(100, maxResults))
  const matches: string[] = []

  let regex: RegExp
  try {
    regex = new RegExp(pattern, 'i')
  } catch {
    regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
  }

  const scanFile = (filePath: string) => {
    const stat = statSync(filePath, { throwIfNoEntry: false })
    if (!stat || !stat.isFile() || stat.size > 512 * 1024) return
    const buf = readFileSync(filePath)
    if (isBinaryBuffer(buf)) return
    const rel = relative(root, filePath).replace(/\\/g, '/')
    const lines = buf.toString('utf8').split(/\r?\n/)
    for (let idx = 0; idx < lines.length; idx++) {
      if (regex.test(lines[idx])) {
        matches.push(`${rel}:${idx + 1}: ${lines[idx].slice(0, 240)}`)
        if (matches.length >= limit) return
      }
    }
  }

  const walk = (dir: string) => {
    if (matches.length >= limit) return
    const stat = statSync(dir, { throwIfNoEntry: false })
    if (!stat) return
    if (stat.isFile()) {
      scanFile(dir)
      return
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (matches.length >= limit) return
      if (ignored.has(entry.name)) continue
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
      } else {
        scanFile(fullPath)
      }
    }
  }

  walk(startDir)
  return matches.length > 0 ? matches.join('\n') : `No matches for "${pattern}".`
}

export interface TextChangeStats {
  addedLines: number
  removedLines: number
  addedWords: number
  removedWords: number
  diffPreview: string
}

function countWords(text: string): number {
  const trimmed = text.trim()
  return trimmed ? trimmed.split(/\s+/).length : 0
}

function lcsDiffLines(oldLines: string[], newLines: string[]): Array<{ kind: ' ' | '+' | '-'; text: string }> {
  let start = 0
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++
  let oldEnd = oldLines.length - 1
  let newEnd = newLines.length - 1
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd--
    newEnd--
  }
  const midOld = oldLines.slice(start, oldEnd + 1)
  const midNew = newLines.slice(start, newEnd + 1)
  if (!midOld.length && !midNew.length) return []
  if (!midOld.length) return midNew.map((text) => ({ kind: '+', text }))
  if (!midNew.length) return midOld.map((text) => ({ kind: '-', text }))

  if (midOld.length * midNew.length > 250_000) {
    return [
      ...midOld.map((text) => ({ kind: '-' as const, text })),
      ...midNew.map((text) => ({ kind: '+' as const, text })),
    ]
  }
  const dp = Array.from({ length: midOld.length + 1 }, () => new Uint32Array(midNew.length + 1))
  for (let i = midOld.length - 1; i >= 0; i--) {
    for (let j = midNew.length - 1; j >= 0; j--) {
      dp[i][j] = midOld[i] === midNew[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const ops: Array<{ kind: ' ' | '+' | '-'; text: string }> = []
  let i = 0
  let j = 0
  while (i < midOld.length && j < midNew.length) {
    if (midOld[i] === midNew[j]) {
      ops.push({ kind: ' ', text: midOld[i++] })
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ kind: '-', text: midOld[i++] })
    } else {
      ops.push({ kind: '+', text: midNew[j++] })
    }
  }
  while (i < midOld.length) ops.push({ kind: '-', text: midOld[i++] })
  while (j < midNew.length) ops.push({ kind: '+', text: midNew[j++] })
  return ops
}

/**
 * Computes line and word deltas plus a concise preview diff between two text snapshots.
 */
export function computeTextChangeStats(beforeText: string | null, afterText: string | null): TextChangeStats {
  if (beforeText === null && afterText === null) {
    return { addedLines: 0, removedLines: 0, addedWords: 0, removedWords: 0, diffPreview: '' }
  }
  if (beforeText === null) {
    const after = afterText ?? ''
    const lines = after.length ? after.split(/\r?\n/) : []
    const previewLines = lines.slice(0, 80).map((line) => `+ ${line}`)
    if (lines.length > 80) previewLines.push(`... (+${lines.length - 80} more lines)`)
    return {
      addedLines: lines.length,
      removedLines: 0,
      addedWords: countWords(after),
      removedWords: 0,
      diffPreview: previewLines.join('\n'),
    }
  }
  if (afterText === null) {
    const lines = beforeText.length ? beforeText.split(/\r?\n/) : []
    const previewLines = lines.slice(0, 80).map((line) => `- ${line}`)
    if (lines.length > 80) previewLines.push(`... (-${lines.length - 80} more lines)`)
    return {
      addedLines: 0,
      removedLines: lines.length,
      addedWords: 0,
      removedWords: countWords(beforeText),
      diffPreview: previewLines.join('\n'),
    }
  }
  const oldLines = beforeText.length ? beforeText.split(/\r?\n/) : []
  const newLines = afterText.length ? afterText.split(/\r?\n/) : []
  const ops = lcsDiffLines(oldLines, newLines)
  const addedOps = ops.filter((op) => op.kind === '+')
  const removedOps = ops.filter((op) => op.kind === '-')
  const changed = ops.filter((op) => op.kind !== ' ')
  const preview = changed.slice(0, 220).map((op) => `${op.kind} ${op.text}`)
  if (changed.length > 220) preview.push(`... (+${changed.length - 220} more changed lines)`)
  return {
    addedLines: addedOps.length,
    removedLines: removedOps.length,
    addedWords: countWords(addedOps.map((op) => op.text).join(' ')),
    removedWords: countWords(removedOps.map((op) => op.text).join(' ')),
    diffPreview: preview.join('\n'),
  }
}

/**
 * Reads full text content of a workspace file for the side-pane code/review inspector.
 */
export function readWorkspaceFileForReview(
  workspaceRoot: string | undefined,
  targetPath: string,
  allowOutsideWorkspace = false,
): { path: string; resolvedPath: string; content: string; lineCount: number; truncated?: boolean } {
  const filePath = resolveWorkspacePath(workspaceRoot, targetPath, allowOutsideWorkspace)
  const stat = statSync(filePath, { throwIfNoEntry: false })
  if (!stat || !stat.isFile()) {
    throw new Error(`File not found: ${targetPath}`)
  }
  const buffer = readFileSync(filePath)
  if (isBinaryBuffer(buffer)) {
    throw new Error(`Binary file preview is not supported for ${targetPath}`)
  }
  const truncated = buffer.length > MAX_READ_BYTES
  const content = (truncated ? buffer.subarray(0, MAX_READ_BYTES) : buffer).toString('utf8')
  const lineCount = content.length ? content.split(/\r?\n/).length : 0
  return {
    path: targetPath,
    resolvedPath: filePath,
    content,
    lineCount,
    truncated,
  }
}

/**
 * Reads an existing text file for diffing, returning null if it does not exist or is binary.
 */
export function readTextForDiff(
  workspaceRoot: string | undefined,
  targetPath: string,
  allowOutsideWorkspace = false,
): { existed: boolean; text: string | null; missingParentFolder?: string } {
  const fullPath = resolveWorkspacePath(workspaceRoot, targetPath, allowOutsideWorkspace)
  const parent = dirname(fullPath)
  let missingParentFolder: string | undefined
  if (!existsSync(parent)) {
    const base = workspaceRoot ? resolve(workspaceRoot) : undefined
    const rel = base ? relative(base, parent).replace(/\\/g, '/') : parent.replace(/\\/g, '/')
    if (rel && rel !== '.' && !rel.startsWith('..')) {
      missingParentFolder = rel
    } else {
      missingParentFolder = parent.replace(/\\/g, '/')
    }
  }
  const stat = statSync(fullPath, { throwIfNoEntry: false })
  if (!stat || !stat.isFile()) {
    return { existed: false, text: null, missingParentFolder }
  }
  const buf = readFileSync(fullPath)
  if (isBinaryBuffer(buf) || buf.length > MAX_WRITE_BYTES) {
    return { existed: true, text: null }
  }
  return { existed: true, text: buf.toString('utf8') }
}

export function writeFileTool(
  workspaceRoot: string | undefined,
  targetPath: string,
  content: string,
  allowOutsideWorkspace = false,
): string {
  if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_BYTES) {
    throw new Error(`Write exceeds 512KB per-call limit`)
  }
  const filePath = resolveWorkspacePath(workspaceRoot, targetPath, allowOutsideWorkspace)
  const existed = existsSync(filePath)
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
  return `${existed ? 'Updated' : 'Created'} ${targetPath} (${Buffer.byteLength(content, 'utf8')} bytes)`
}

export function editFileTool(
  workspaceRoot: string | undefined,
  targetPath: string,
  oldText: string,
  newText: string,
  replaceAll = false,
  allowOutsideWorkspace = false,
): string {
  const filePath = resolveWorkspacePath(workspaceRoot, targetPath, allowOutsideWorkspace)
  const stat = statSync(filePath, { throwIfNoEntry: false })
  if (!stat || !stat.isFile()) {
    throw new Error(`File not found: ${targetPath}`)
  }
  const original = readFileSync(filePath, 'utf8')
  if (!oldText) {
    throw new Error('oldText must not be empty')
  }
  if (!original.includes(oldText)) {
    throw new Error(`Target snippet not found in ${targetPath}`)
  }
  const updated = replaceAll ? original.split(oldText).join(newText) : original.replace(oldText, newText)
  if (Buffer.byteLength(updated, 'utf8') > MAX_WRITE_BYTES) {
    throw new Error('Edited file exceeds 512KB limit')
  }
  writeFileSync(filePath, updated, 'utf8')
  return `Edited ${targetPath} (${replaceAll ? 'all occurrences' : 'first occurrence'})`
}

export function deleteFileTool(
  workspaceRoot: string | undefined,
  targetPath: string,
  allowOutsideWorkspace = false,
): string {
  const filePath = resolveWorkspacePath(workspaceRoot, targetPath, allowOutsideWorkspace)
  const stat = statSync(filePath, { throwIfNoEntry: false })
  if (!stat) {
    throw new Error(`File not found: ${targetPath}`)
  }
  if (stat.isDirectory()) {
    throw new Error(`delete_file only removes files, not directories: ${targetPath}`)
  }
  unlinkSync(filePath)
  return `Deleted ${targetPath}`
}

export function renameFileTool(
  workspaceRoot: string | undefined,
  fromPath: string,
  toPath: string,
  allowOutsideWorkspace = false,
): string {
  const src = resolveWorkspacePath(workspaceRoot, fromPath, allowOutsideWorkspace)
  const dest = resolveWorkspacePath(workspaceRoot, toPath, allowOutsideWorkspace)
  if (!existsSync(src)) {
    throw new Error(`Source path not found: ${fromPath}`)
  }
  if (existsSync(dest)) {
    throw new Error(`Destination already exists: ${toPath}`)
  }
  mkdirSync(dirname(dest), { recursive: true })
  renameSync(src, dest)
  return `Moved ${fromPath} -> ${toPath}`
}

export function getFileMetadataTool(
  workspaceRoot: string | undefined,
  targetPath: string,
  allowOutsideWorkspace = false,
): string {
  const fullPath = resolveWorkspacePath(workspaceRoot, targetPath, allowOutsideWorkspace)
  const stat = statSync(fullPath, { throwIfNoEntry: false })
  if (!stat) {
    throw new Error(`Path not found: ${targetPath}`)
  }
  return JSON.stringify(
    {
      path: targetPath,
      type: stat.isDirectory() ? 'directory' : 'file',
      sizeBytes: stat.size,
      createdAt: stat.birthtime.toISOString(),
      modifiedAt: stat.mtime.toISOString(),
    },
    null,
    2,
  )
}

export function readFileSnapshot(
  workspaceRoot: string | undefined,
  targetPath: string,
  allowOutsideWorkspace = false,
): string | null | undefined {
  const fullPath = resolveWorkspacePath(workspaceRoot, targetPath, allowOutsideWorkspace)
  const stat = statSync(fullPath, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || stat.size > 256 * 1024) return undefined
  const buf = readFileSync(fullPath)
  if (isBinaryBuffer(buf)) return undefined
  return buf.toString('utf8')
}

export function restoreFileSnapshot(
  workspaceRoot: string | undefined,
  targetPath: string,
  snapshot: string | null,
  allowOutsideWorkspace = false,
): string {
  const fullPath = resolveWorkspacePath(workspaceRoot, targetPath, allowOutsideWorkspace)
  if (snapshot === null) {
    if (existsSync(fullPath)) unlinkSync(fullPath)
    return `Reverted ${targetPath} (removed newly created file)`
  }
  mkdirSync(dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, snapshot, 'utf8')
  return `Reverted ${targetPath} to pre-edit contents (${Buffer.byteLength(snapshot, 'utf8')} bytes)`
}

export function loadProjectInstructions(workspaceRoot: string | undefined): string | undefined {
  if (!workspaceRoot) return undefined
  const candidates = ['.lumas/instructions.md', 'LUMAS.md', 'AGENTS.md']
  for (const rel of candidates) {
    try {
      const fullPath = resolveWorkspacePath(workspaceRoot, rel)
      const stat = statSync(fullPath, { throwIfNoEntry: false })
      if (stat && stat.isFile() && stat.size > 0) {
        const buf = readFileSync(fullPath)
        if (!isBinaryBuffer(buf)) {
          return buf.subarray(0, 12 * 1024).toString('utf8').trim()
        }
      }
    } catch {
      // Ignore inaccessible project instruction file
    }
  }
  return undefined
}

export async function runGitReadOnlyTool(
  workspaceRoot: string | undefined,
  action: 'status' | 'diff' | 'log' | 'branches',
  allowOutsideWorkspace = false,
): Promise<string> {
  const root = resolveWorkspacePath(workspaceRoot, '.', allowOutsideWorkspace)
  const argsByAction: Record<'status' | 'diff' | 'log' | 'branches', string[]> = {
    status: ['status', '--short', '--branch'],
    diff: ['diff', '--stat', '--patch', '--unified=3'],
    log: ['log', '-n', '15', '--oneline'],
    branches: ['branch', '--list'],
  }
  try {
    const { stdout, stderr } = await execFileAsync('git', argsByAction[action], {
      cwd: root,
      timeout: 15_000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
    })
    const combined = `${stdout}${stderr ? `\n${stderr}` : ''}`.trim()
    return combined ? combined.slice(0, 32_000) : `(git ${action}: clean / no output)`
  } catch (error) {
    const err = error as { stderr?: string; message?: string }
    return `git ${action} failed: ${(err.stderr || err.message || 'unknown error').trim()}`
  }
}

export async function runGitManageTool(
  workspaceRoot: string | undefined,
  action: 'create_branch' | 'switch_branch' | 'commit',
  options: { branchName?: string; message?: string; files?: string[] },
  allowOutsideWorkspace = false,
): Promise<string> {
  const root = resolveWorkspacePath(workspaceRoot, '.', allowOutsideWorkspace)
  const runGit = async (args: string[]) => {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd: root,
      timeout: 20_000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
    })
    return `${stdout}${stderr ? `\n${stderr}` : ''}`.trim()
  }

  if (action === 'create_branch' || action === 'switch_branch') {
    const name = (options.branchName || '').trim()
    if (!name || name.startsWith('-') || /[\s~^:?*[\]\\]/.test(name)) {
      throw new Error(`Invalid git branch name: "${name}"`)
    }
    const args = action === 'create_branch' ? ['checkout', '-b', name] : ['checkout', name]
    return (await runGit(args)) || `Switched to branch ${name}`
  }

  const commitMsg = (options.message || '').trim()
  if (!commitMsg) {
    throw new Error('Commit message is required')
  }
  const files = (options.files || []).filter((f) => f.trim().length > 0)
  if (files.length > 0) {
    for (const file of files) {
      resolveWorkspacePath(workspaceRoot, file, allowOutsideWorkspace)
    }
    await runGit(['add', '--', ...files])
  } else {
    await runGit(['add', '-A'])
  }
  return (await runGit(['commit', '-m', commitMsg])) || 'Commit created'
}

export function getSystemInfoTool(): string {
  const cpus = os.cpus()
  const info = {
    platform: process.platform,
    release: os.release(),
    arch: process.arch,
    hostname: os.hostname(),
    cpuModel: cpus[0]?.model,
    cpuCount: cpus.length,
    totalMemoryGB: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
    freeMemoryGB: Number((os.freemem() / 1024 ** 3).toFixed(2)),
    nodeVersion: process.versions.node,
  }
  return JSON.stringify(info, null, 2)
}

export async function getSystemDiagnosticsTool(
  scope: 'summary' | 'processes' | 'disk' | 'network',
): Promise<string> {
  if (scope === 'summary') return getSystemInfoTool()

  const psCommandByScope: Record<'processes' | 'disk' | 'network', string> = {
    processes:
      "Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 20 Name, Id, @{n='RAM_MB';e={[math]::Round($_.WorkingSet64/1MB,1)}}, @{n='CPU_Sec';e={[math]::Round($_.CPU,2)}} | ConvertTo-Json",
    disk:
      "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID, VolumeName, @{n='FreeGB';e={[math]::Round($_.FreeSpace/1GB,2)}}, @{n='SizeGB';e={[math]::Round($_.Size/1GB,2)}} | ConvertTo-Json",
    network:
      'Get-NetAdapter | Select-Object Name, InterfaceDescription, Status, LinkSpeed | ConvertTo-Json',
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psCommandByScope[scope]],
      { timeout: 15_000, maxBuffer: 256 * 1024, windowsHide: true },
    )
    const out = stdout.trim() || stderr.trim()
    return out.slice(0, 32_000) || '(no output)'
  } catch (error) {
    return `System diagnostics (${scope}) failed: ${error instanceof Error ? error.message : 'unknown error'}`
  }
}

function decodeXmlEntities(xml: string): string {
  return xml
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

function extractZipEntry(zipBuffer: Buffer, targetFileName: string): Buffer | undefined {
  let offset = 0
  while (offset + 30 <= zipBuffer.length) {
    if (zipBuffer.readUInt32LE(offset) !== 0x04034b50) break
    const compression = zipBuffer.readUInt16LE(offset + 8)
    const compressedSize = zipBuffer.readUInt32LE(offset + 18)
    const fileNameLen = zipBuffer.readUInt16LE(offset + 26)
    const extraLen = zipBuffer.readUInt16LE(offset + 28)
    const nameStart = offset + 30
    const dataStart = nameStart + fileNameLen + extraLen
    const entryName = zipBuffer.subarray(nameStart, nameStart + fileNameLen).toString('utf8')
    const dataEnd = dataStart + compressedSize
    if (dataEnd > zipBuffer.length) break

    if (entryName === targetFileName) {
      const compressed = zipBuffer.subarray(dataStart, dataEnd)
      if (compression === 0) return compressed
      if (compression === 8) return inflateRawSync(compressed, { maxOutputLength: 4 * 1024 * 1024 })
      return undefined
    }
    // Data descriptor flag (bit 3) means sizes may follow payload; fall back to central directory scan if needed
    if (compressedSize === 0 && (zipBuffer.readUInt16LE(offset + 6) & 0x08) !== 0) break
    offset = dataEnd
  }

  // Fallback: scan ZIP Central Directory from end of file
  const minEocd = Math.max(0, zipBuffer.length - 65_557)
  for (let pos = zipBuffer.length - 22; pos >= minEocd; pos--) {
    if (zipBuffer.readUInt32LE(pos) === 0x06054b50) {
      const cdOffset = zipBuffer.readUInt32LE(pos + 16)
      const cdSize = zipBuffer.readUInt32LE(pos + 12)
      let ptr = cdOffset
      while (ptr + 46 <= cdOffset + cdSize && ptr + 46 <= zipBuffer.length) {
        if (zipBuffer.readUInt32LE(ptr) !== 0x02014b50) break
        const compression = zipBuffer.readUInt16LE(ptr + 10)
        const compressedSize = zipBuffer.readUInt32LE(ptr + 20)
        const nameLen = zipBuffer.readUInt16LE(ptr + 28)
        const extraLen = zipBuffer.readUInt16LE(ptr + 30)
        const commentLen = zipBuffer.readUInt16LE(ptr + 32)
        const localHeaderOffset = zipBuffer.readUInt32LE(ptr + 42)
        const name = zipBuffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8')
        if (name === targetFileName) {
          const lNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26)
          const lExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28)
          const start = localHeaderOffset + 30 + lNameLen + lExtraLen
          const raw = zipBuffer.subarray(start, start + compressedSize)
          if (compression === 0) return raw
          if (compression === 8) return inflateRawSync(raw, { maxOutputLength: 4 * 1024 * 1024 })
          return undefined
        }
        ptr += 46 + nameLen + extraLen + commentLen
      }
      break
    }
  }
  return undefined
}

export function extractDocxText(buffer: Buffer): string | undefined {
  try {
    const xmlBuf = extractZipEntry(buffer, 'word/document.xml')
    if (!xmlBuf) return undefined
    const xml = xmlBuf.toString('utf8')
    const text = decodeXmlEntities(
      xml
        .replace(/<\/w:p>/g, '\n')
        .replace(/<w:tab\/>/g, '\t')
        .replace(/<[^>]+>/g, ''),
    )
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    return text ? text.slice(0, MAX_ATTACHMENT_BYTES) : undefined
  } catch {
    return undefined
  }
}

export function extractPdfText(buffer: Buffer): string | undefined {
  const chunks: string[] = []
  const collectOperators = (textStream: string) => {
    const literalMatches = textStream.match(/\((?:\\.|[^\\()])*\)\s*Tj/g) || []
    for (const m of literalMatches) {
      const inner = m.replace(/\)\s*Tj$/, '').slice(1)
      chunks.push(inner.replace(/\\([()\\])/g, '$1').replace(/\\n/g, '\n'))
    }
    const arrayMatches = textStream.match(/\[[^\]]*\]\s*TJ/g) || []
    for (const arr of arrayMatches) {
      const parts = arr.match(/\((?:\\.|[^\\()])*\)/g) || []
      const joined = parts.map((p) => p.slice(1, -1).replace(/\\([()\\])/g, '$1')).join('')
      if (joined) chunks.push(joined)
    }
  }

  const rawLatin1 = buffer.toString('latin1')
  collectOperators(rawLatin1)

  // Decompress FlateDecode streams when present
  let searchPos = 0
  while (chunks.join(' ').length < MAX_ATTACHMENT_BYTES) {
    const streamIdx = rawLatin1.indexOf('stream', searchPos)
    if (streamIdx < 0) break
    const endIdx = rawLatin1.indexOf('endstream', streamIdx + 6)
    if (endIdx < 0) break
    let dataStart = streamIdx + 6
    if (rawLatin1[dataStart] === '\r' && rawLatin1[dataStart + 1] === '\n') dataStart += 2
    else if (rawLatin1[dataStart] === '\n' || rawLatin1[dataStart] === '\r') dataStart += 1
    let dataEnd = endIdx
    if (rawLatin1[dataEnd - 1] === '\n') dataEnd--
    if (rawLatin1[dataEnd - 1] === '\r') dataEnd--
    if (dataEnd > dataStart && dataEnd - dataStart < 2 * 1024 * 1024) {
      try {
        const inflated = inflateSync(buffer.subarray(dataStart, dataEnd), { maxOutputLength: 4 * 1024 * 1024 }).toString('latin1')
        collectOperators(inflated)
      } catch {
        // Non-deflate or encrypted stream
      }
    }
    searchPos = endIdx + 9
  }

  const combined = chunks.join(' ').replace(/\s+/g, ' ').trim()
  return combined ? combined.slice(0, MAX_ATTACHMENT_BYTES) : undefined
}

export function extractAttachmentContext(attachments: PreparedAttachment[]): string[] {
  const textSections: string[] = []

  for (const att of attachments) {
    const buf = att.documentBytes
    if (!buf) {
      textSections.push(`Attachment "${att.name}" (${att.mimeType}, ${att.size} bytes): file contents unavailable`)
      continue
    }
    const ext = extname(att.name).toLowerCase()
    if (ext === '.docx') {
      const docxText = extractDocxText(buf)
      if (docxText) {
        textSections.push(`### Attachment (DOCX): ${att.name}\n\`\`\`\n${docxText}\n\`\`\``)
        continue
      }
    }

    if (ext === '.pdf') {
      const pdfText = extractPdfText(buf)
      if (pdfText) {
        textSections.push(`### Attachment (PDF): ${att.name}\n\`\`\`\n${pdfText}\n\`\`\``)
        continue
      }
    }

    const isText =
      TEXT_EXTENSIONS.has(ext) ||
      att.mimeType.startsWith('text/') ||
      att.mimeType === 'application/json' ||
      att.mimeType === 'application/xml'

    if (isText) {
      if (!isBinaryBuffer(buf)) {
        const snippet = buf.subarray(0, MAX_ATTACHMENT_BYTES).toString('utf8')
        const truncated = buf.length > MAX_ATTACHMENT_BYTES ? '\n... (truncated at 64KB)' : ''
        textSections.push(`### Attachment: ${att.name}\n\`\`\`\n${snippet}${truncated}\n\`\`\``)
        continue
      }
    }

    textSections.push(
      `Attachment "${att.name}" (${att.mimeType || ext || 'binary'}, ${buf.length} bytes) — binary or scanned document with no extractable plain text.`,
    )
  }

  return textSections
}
