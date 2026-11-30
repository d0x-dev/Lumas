import type Database from 'better-sqlite3'
import type { Attachment, ChatMessage } from '../../src/shared/contracts'
import type { ToolDefinition } from './providers/adapters'

export const recallTool: ToolDefinition = {
  name: 'recall_conversation',
  description: 'Read earlier messages from this chat. Search by topic, browse chronologically, or read the exact text of a message in chunks.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['search', 'browse', 'read'] },
      query: { type: 'string', description: 'Words to search for' },
      messageId: { type: 'string', description: 'Message to read' },
      part: { type: 'string', enum: ['text', 'attachments', 'steps'], description: 'Read message text (default), attachment descriptions, or recorded tool steps.' },
      afterId: { type: 'string', description: 'Browse messages after this result' },
      offset: { type: 'integer', minimum: 0, description: 'Character offset returned by the previous read' },
    },
    required: ['action'],
  },
}

interface Passage {
  id: string
  role: 'user' | 'assistant'
  createdAt: string
  excerpt: string
}

const commonWords = new Set('a an the and but for with from that this those these our you your how what when where which was were have has did does about tell remind earlier before again please said chat'.split(' '))
const transcript = "m.role IN ('user','assistant') AND COALESCE(m.status, 'complete') <> 'streaming'"
const chronological = '(m.created_at, m.rowid)'
const cursorSql = '(SELECT created_at, rowid FROM messages WHERE conversation_id = @cid AND id = @cursor)'
const recentCount = 32
const recentChars = 48_000

export class ConversationMemory {
  constructor(private readonly db: Database.Database) {
    // Older installations build their text index on demand, in small transactions.
    // Content stays in messages; FTS references it by its stable SQLite rowid.
    db.exec(`
      CREATE TABLE IF NOT EXISTS recall_progress (conversation_id TEXT PRIMARY KEY, last_rowid INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS recall_conversation_rows ON messages(conversation_id);
      CREATE VIRTUAL TABLE IF NOT EXISTS recall_index USING fts5(
        conversation_id, content, content='messages', content_rowid='rowid'
      );
      CREATE TRIGGER IF NOT EXISTS recall_on_update AFTER UPDATE OF content ON messages
      WHEN old.content != new.content AND old.rowid <= (SELECT last_rowid FROM recall_progress WHERE conversation_id = old.conversation_id)
      BEGIN
        INSERT INTO recall_index(recall_index, rowid, conversation_id, content) VALUES ('delete', old.rowid, old.conversation_id, old.content);
        INSERT INTO recall_index(rowid, conversation_id, content) VALUES (new.rowid, new.conversation_id, new.content);
      END;
      CREATE TRIGGER IF NOT EXISTS recall_on_delete AFTER DELETE ON messages
      WHEN old.rowid <= (SELECT last_rowid FROM recall_progress WHERE conversation_id = old.conversation_id)
      BEGIN
        INSERT INTO recall_index(recall_index, rowid, conversation_id, content) VALUES ('delete', old.rowid, old.conversation_id, old.content);
      END;
      CREATE TRIGGER IF NOT EXISTS recall_on_reused_rowid AFTER INSERT ON messages
      WHEN new.rowid <= (SELECT last_rowid FROM recall_progress WHERE conversation_id = new.conversation_id)
      BEGIN
        INSERT INTO recall_index(rowid, conversation_id, content) VALUES (new.rowid, new.conversation_id, new.content);
      END;
      CREATE TRIGGER IF NOT EXISTS recall_forget_conversation AFTER DELETE ON conversations
      BEGIN DELETE FROM recall_progress WHERE conversation_id = old.id; END;
    `)
  }

  recent(conversationId: string, modelWindow?: number) {
    const budget = modelWindow && modelWindow > 0 ? Math.max(1000, Math.min(recentChars, modelWindow * 2 - 8000)) : recentChars
    const rows = this.db.prepare(`
      SELECT id, role, substr(content, 1, ?) AS content, attachments_json, status, created_at
      FROM messages WHERE conversation_id = ? AND role IN ('user','assistant')
      ORDER BY created_at DESC, rowid DESC LIMIT ?
    `).iterate(budget + 1, conversationId, recentCount + 1)
    const messages: ChatMessage[] = []
    let remaining = budget
    let hasEarlier = false
    let latestId: string | undefined
    for (const row of rows as Iterable<{
      id: string; role: 'user' | 'assistant'; content: string; created_at: string
      attachments_json: string | null; status: ChatMessage['status']
    }>) {
      latestId ??= row.id
      if (messages.length >= recentCount || row.content.length > remaining) {
        hasEarlier = true
        break
      }
      remaining -= row.content.length
      const attachments: Attachment[] | undefined = row.attachments_json ? JSON.parse(row.attachments_json) : undefined
      messages.push({ id: row.id, conversationId, role: row.role, content: row.content, createdAt: row.created_at, attachments, status: row.status })
    }
    return { messages: messages.reverse(), hasEarlier, latestId }
  }

  private async index(conversationId: string, signal?: AbortSignal) {
    const copyBatch = this.db.transaction(() => {
      const progress = this.db.prepare('SELECT last_rowid FROM recall_progress WHERE conversation_id = ?').get(conversationId) as { last_rowid: number } | undefined
      const last = progress?.last_rowid ?? 0
      const upto = this.db.prepare('SELECT max(rowid) FROM (SELECT rowid FROM messages WHERE conversation_id = ? AND rowid > ? ORDER BY rowid LIMIT 64)')
        .pluck().get(conversationId, last) as number | null
      if (upto === null) return false
      this.db.prepare(`INSERT INTO recall_index(rowid, conversation_id, content)
        SELECT rowid, conversation_id, content FROM messages WHERE conversation_id = ? AND rowid > ? AND rowid <= ?`).run(conversationId, last, upto)
      this.db.prepare('INSERT OR REPLACE INTO recall_progress(conversation_id, last_rowid) VALUES (?, ?)').run(conversationId, upto)
      return true
    })
    for (;;) {
      signal?.throwIfAborted()
      if (!copyBatch()) return
      await new Promise<void>(resolve => setImmediate(resolve))
    }
  }

  private async search(cid: string, query: string, beforeId?: string, signal?: AbortSignal): Promise<Passage[]> {
    const tokens = [...new Set(query.slice(0, 2048).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
    const terms = tokens.filter(token => !commonWords.has(token)).slice(0, 16)
    if (!terms.length) return []
    await this.index(cid, signal)
    const match = `conversation_id : "${cid.replace(/"/g, '""')}" AND content : (${terms.map(word => `"${word}"`).join(' OR ')})`
    const before = beforeId ? ` AND ${chronological} < ${cursorSql}` : ''
    return this.db.prepare(`
      SELECT m.id, m.role, m.created_at AS createdAt, substr(snippet(recall_index, 1, '', '', ' … ', 60), 1, 1000) AS excerpt
      FROM recall_index JOIN messages m ON m.rowid = recall_index.rowid
      WHERE recall_index MATCH @match AND m.conversation_id = @cid AND ${transcript}${before}
      ORDER BY rank LIMIT 6
    `).all({ cid, match, ...(beforeId ? { cursor: beforeId } : {}) }) as Passage[]
  }

  private browse(cid: string, afterId?: string, beforeId?: string, limit = 8): Passage[] {
    const range = afterId ? ` AND ${chronological} > ${cursorSql}` : beforeId ? ` AND ${chronological} < ${cursorSql}` : ''
    return this.db.prepare(`
      SELECT m.id, m.role, m.created_at AS createdAt,
        CASE WHEN m.content <> '' THEN substr(m.content, 1, 520)
          WHEN m.attachments_json IS NOT NULL THEN '[Attachments]'
          WHEN m.meta_json IS NOT NULL THEN '[Recorded activity]'
          ELSE '' END AS excerpt
      FROM messages m WHERE m.conversation_id = @cid AND ${transcript}${range}
      ORDER BY m.created_at, m.rowid LIMIT @limit
    `).all({ cid, limit, ...(afterId || beforeId ? { cursor: afterId || beforeId } : {}) }) as Passage[]
  }

  async excerpts(cid: string, query: string, beforeId?: string, signal?: AbortSignal): Promise<Passage[]> {
    const opening = this.browse(cid, undefined, beforeId, 2)
    const matches = await this.search(cid, query, beforeId, signal)
    return [...new Map([...opening, ...matches].map(passage => [passage.id, passage])).values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async lookup(cid: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    switch (args.action) {
      case 'search':
        if (typeof args.query !== 'string' || !args.query.trim()) throw new Error('Enter words to search for.')
        return this.search(cid, args.query, undefined, signal)
      case 'browse':
        return this.browse(cid, typeof args.afterId === 'string' ? args.afterId : undefined)
      case 'read': {
        if (typeof args.messageId !== 'string') throw new Error('A message ID is required.')
        const offset = args.offset ?? 0
        if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid message offset.')
        const part = args.part ?? 'text'
        let column = 'm.content'
        if (part === 'attachments') column = "COALESCE(m.attachments_json, '[]')"
        else if (part === 'steps') column = "CASE WHEN json_valid(m.meta_json) THEN COALESCE(json_extract(m.meta_json, '$.steps'), '[]') ELSE '[]' END"
        else if (part !== 'text') throw new Error('Choose text, attachments, or steps.')
        const row = this.db.prepare(`
          SELECT m.id, m.role, m.created_at AS createdAt, substr(${column}, ?, 6000) AS text, length(${column}) AS length
          FROM messages m WHERE m.conversation_id = ? AND m.id = ? AND ${transcript}
        `).get(offset + 1, cid, args.messageId) as { id: string; role: string; createdAt: string; text: string; length: number } | undefined
        if (!row) throw new Error('Message not found in this chat.')
        return { ...row, nextOffset: offset + 6000 < row.length ? offset + 6000 : null }
      }
      default: throw new Error('Choose search, browse, or read.')
    }
  }
}
