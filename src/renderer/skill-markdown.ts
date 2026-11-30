import { FAILSAFE_SCHEMA, load } from 'js-yaml'
import { SKILL_LIMITS, type InstructionSkill } from '@shared/contracts'

export async function readSkillMarkdown(file: File): Promise<InstructionSkill> {
  if (!/\.md$/i.test(file.name)) throw new Error('Select a Markdown (.md) file.')
  if (file.size > 256 * 1024) throw new Error('Select a Markdown file smaller than 256 KB.')
  const text = (await file.text()).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  if (!text || text.includes('\0')) throw new Error('The file must contain plain Markdown text.')
  let instructions = text
  let name = ''
  let description = ''
  if (/^---[ \t]*\n/.test(text)) {
    const header = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)
    if (!header) throw new Error('Close the YAML header with a line containing three dashes.')
    const fields = load(header[1], { schema: FAILSAFE_SCHEMA })
    if (typeof fields !== 'object' || !fields || Array.isArray(fields)) throw new Error('The skill header must contain named fields.')
    if ('name' in fields && typeof fields.name !== 'string') throw new Error('The skill name must be text.')
    if ('description' in fields && typeof fields.description !== 'string') throw new Error('The description must be text.')
    name = 'name' in fields ? String(fields.name).trim() : ''
    description = 'description' in fields ? String(fields.description).trim() : ''
    instructions = text.slice(header[0].length).trim()
  }
  if (!instructions) throw new Error('The Markdown file needs instructions below its header.')
  const heading = /^#\s+(.+?)\s*$/m.exec(instructions)
  name ||= heading?.[1] || file.name.slice(0, -3)
  if (name.length > SKILL_LIMITS.name || description.length > SKILL_LIMITS.description) {
    throw new Error('Shorten the skill name or description before importing.')
  }
  if (instructions.length > SKILL_LIMITS.instructions) throw new Error('Skills support up to 32,000 instruction characters.')
  return { id: crypto.randomUUID(), name, description, instructions, enabled: false }
}
