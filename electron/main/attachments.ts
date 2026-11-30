import { randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import { basename } from 'node:path'
import { imageSize } from 'image-size'
import { ATTACHMENT_LIMITS, type Attachment } from '../../src/shared/contracts'

export type PreparedAttachment = Attachment & { bytes?: Buffer; documentBytes?: Buffer }
const mimeForType: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }
const draftLimit = 4 * ATTACHMENT_LIMITS.imageBytes
const documentLimit = 12 * 1024 * 1024

// Draft bytes belong to this process until the message and its image snapshots commit to SQLite.
export class AttachmentDrafts {
  private readonly entries = new Map<string, PreparedAttachment>()
  private stagedBytes = 0

  private stage(item: PreparedAttachment & { id: string }): Attachment {
    const size = item.bytes?.length ?? item.documentBytes?.length ?? 0
    while (this.entries.size && (this.entries.size >= 128 || this.stagedBytes + size > draftLimit)) {
      const oldest = this.entries.keys().next().value!
      this.discard(oldest)
    }
    this.entries.set(item.id, item)
    this.stagedBytes += size
    const { bytes, documentBytes, ...summary } = item
    return summary
  }

  private discard(id: string) {
    const item = this.entries.get(id)
    this.stagedBytes -= item?.bytes?.length ?? item?.documentBytes?.length ?? 0
    this.entries.delete(id)
  }

  importImage(name: string, input: Uint8Array): Attachment {
    if (!input.byteLength || input.byteLength > ATTACHMENT_LIMITS.perImage) throw new Error('Choose an image up to 5 MiB.')
    let info
    try { info = imageSize(input) } catch { throw new Error('Choose a valid PNG, JPEG, WebP, or GIF image.') }
    const mimeType = mimeForType[info.type ?? '']
    if (!mimeType) throw new Error('Supported image formats are PNG, JPEG, WebP, and GIF.')
    if (!info.width || !info.height || info.width * info.height > 48_000_000) throw new Error('Resize the image to 48 megapixels or less.')
    return this.stage({ id: randomUUID(), name: basename(name) || 'Image', mimeType, size: input.byteLength, bytes: Buffer.from(input) })
  }

  async pick(path: string, mimeType: string): Promise<Attachment> {
    const file = await open(path, 'r')
    try {
      const stat = await file.stat()
      if (!stat.isFile()) throw new Error('Choose a regular file.')
      const isImage = mimeType.startsWith('image/')
      if (isImage && (!stat.size || stat.size > ATTACHMENT_LIMITS.perImage)) throw new Error('Choose an image up to 5 MiB.')
      if (!isImage && stat.size > documentLimit) throw new Error(`Choose a document up to 12 MiB: ${basename(path)}`)
      // Snapshot this handle during selection so later requests never reopen a renderer path.
      const buffer = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
        if (!bytesRead) throw new Error('This file changed during selection. Choose it again.')
        offset += bytesRead
      }
      if (isImage) return this.importImage(basename(path), buffer)
      return this.stage({ id: randomUUID(), name: basename(path), path, mimeType, size: stat.size, documentBytes: buffer })
    } finally { await file.close() }
  }

  image(id: string): Buffer | undefined { return this.entries.get(id)?.bytes }

  resolve(attachments: Attachment[]): PreparedAttachment[] {
    const resolved = attachments.map(attachment => {
      const item = attachment.id && this.entries.get(attachment.id)
      if (!item) throw new Error(`Attach "${attachment.name}" again using the file picker or paste it into the composer.`)
      return item
    })
    if (resolved.reduce((size, item) => size + (item.bytes?.length ?? 0), 0) > ATTACHMENT_LIMITS.imageBytes) {
      throw new Error('Attach up to 12 MiB of images per message.')
    }
    return resolved
  }
}
