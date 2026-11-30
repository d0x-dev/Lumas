import { type ImgHTMLAttributes, useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, Download, FileText, Image as ImageIcon, LoaderCircle, Maximize2, X } from 'lucide-react'
import { ATTACHMENT_LIMITS, type Attachment } from '@shared/contracts'
import './chat-attachments.css'

export async function importImageFiles(files: File[], existing: Attachment[]): Promise<Attachment[]> {
  if (files.length + existing.length > ATTACHMENT_LIMITS.files) throw new Error('A message can contain up to 20 files.')
  const selectedBytes = files.reduce((size, file) => size + file.size, 0)
  const previousBytes = existing.reduce((size, file) => size + (file.mimeType.startsWith('image/') ? file.size : 0), 0)
  if (selectedBytes + previousBytes > ATTACHMENT_LIMITS.imageBytes) throw new Error('Attach up to 12 MiB of images per message.')
  for (const file of files) {
    if (file.size > ATTACHMENT_LIMITS.perImage) throw new Error(`Resize ${file.name} to 5 MiB or less.`)
  }
  const added: Attachment[] = []
  for (const file of files) added.push(await window.lumas.importImage(file.name || 'Pasted image', new Uint8Array(await file.arrayBuffer())))
  return added
}

export function ImagePreviewModal({
  src,
  title,
  loading = false,
  failed = false,
  onClose,
}: {
  src?: string
  title: string
  loading?: boolean
  failed?: boolean
  onClose: () => void
}) {
  const [dimensions, setDimensions] = useState('')

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [onClose])

  return (
    <div
      className="modal-backdrop image-preview-backdrop"
      role="presentation"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section className="image-preview-modal" role="dialog" aria-modal="true" aria-label={`Image preview: ${title}`}>
        <header className="image-preview-header">
          <div className="image-preview-title">
            <strong title={title}>{title}</strong>
            {dimensions && <small>{dimensions}</small>}
          </div>
          <button type="button" className="icon-button" aria-label="Close image preview" onClick={onClose}>
            <X size={17} />
          </button>
        </header>
        <div className="image-preview-stage">
          {src && !failed ? (
            <img
              src={src}
              alt={title}
              onLoad={event => {
                const img = event.currentTarget
                if (img.naturalWidth && img.naturalHeight) {
                  setDimensions(`${img.naturalWidth} × ${img.naturalHeight}`)
                }
              }}
            />
          ) : loading ? (
            <div className="image-preview-status">
              <LoaderCircle size={20} className="spin" />
              <span>Loading image…</span>
            </div>
          ) : (
            <div className="image-preview-status">
              <ImageIcon size={22} />
              <span>Image preview unavailable</span>
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

function ImageAttachmentRow({
  file,
  messageStatus,
  onRemove,
}: {
  file: Attachment
  messageStatus?: string
  onRemove?: () => void
}) {
  const [url, setUrl] = useState('')
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const objectUrlRef = useRef<string | undefined>(undefined)
  const mountedRef = useRef(true)

  const loadImage = useCallback(async () => {
    if (!file.id) {
      setFailed(true)
      return ''
    }
    setLoading(true)
    setFailed(false)
    try {
      const bytes = await window.lumas.getAttachmentImage(file.id)
      if (!mountedRef.current) return ''
      if (!bytes || !bytes.length) {
        setFailed(true)
        return ''
      }
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
      const nextUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: file.mimeType }))
      objectUrlRef.current = nextUrl
      setUrl(nextUrl)
      setFailed(false)
      return nextUrl
    } catch {
      if (mountedRef.current) setFailed(true)
      return ''
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [file.id, file.mimeType])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current)
        objectUrlRef.current = undefined
      }
    }
  }, [])

  useEffect(() => {
    if (!url && file.id) {
      void loadImage()
    }
  }, [file.id, messageStatus, url, loadImage])

  function openPreview() {
    setPreviewOpen(true)
    if (!url && file.id) {
      void loadImage()
    }
  }

  return (
    <>
      <div className="chat-attachment is-image">
        <button
          type="button"
          className="chat-attachment-trigger"
          title={`Preview ${file.name}`}
          aria-label={`Preview ${file.name}`}
          onClick={openPreview}
        >
          <span className="image-thumb">
            {url && !failed ? (
              <img src={url} alt={file.name} onError={() => setFailed(true)} />
            ) : loading ? (
              <LoaderCircle size={16} className="spin" />
            ) : (
              <ImageIcon size={18} />
            )}
          </span>
          <span className="chat-attachment-name" title={file.name}>{file.name}</span>
          <Maximize2 size={12} className="chat-attachment-zoom" aria-hidden="true" />
        </button>
        {onRemove && (
          <button
            type="button"
            className="attachment-remove"
            aria-label={`Remove ${file.name}`}
            onClick={event => {
              event.stopPropagation()
              onRemove()
            }}
          >
            <X size={13} />
          </button>
        )}
      </div>
      {previewOpen && (
        <ImagePreviewModal
          src={url}
          title={file.name}
          loading={loading}
          failed={failed && !loading}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </>
  )
}

function GeneratedImageCard({
  file,
  messageStatus,
}: {
  file: Attachment
  messageStatus?: string
}) {
  const [url, setUrl] = useState('')
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null)
  const [copied, setCopied] = useState(false)
  const objectUrlRef = useRef<string | undefined>(undefined)
  const mountedRef = useRef(true)

  const loadImage = useCallback(async () => {
    if (!file.id) {
      setFailed(true)
      return ''
    }
    setLoading(true)
    setFailed(false)
    try {
      const bytes = await window.lumas.getAttachmentImage(file.id)
      if (!mountedRef.current) return ''
      if (!bytes || !bytes.length) {
        setFailed(true)
        return ''
      }
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
      const nextUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: file.mimeType }))
      objectUrlRef.current = nextUrl
      setUrl(nextUrl)
      setFailed(false)
      return nextUrl
    } catch {
      if (mountedRef.current) setFailed(true)
      return ''
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [file.id, file.mimeType])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current)
        objectUrlRef.current = undefined
      }
    }
  }, [])

  useEffect(() => {
    if (!url && file.id) {
      void loadImage()
    }
  }, [file.id, messageStatus, url, loadImage])

  function handleCopyPath(e: React.MouseEvent) {
    e.stopPropagation()
    if (file.path) {
      void navigator.clipboard.writeText(file.path)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }

  function handleDownload(e: React.MouseEvent) {
    e.stopPropagation()
    if (!url) return
    const a = document.createElement('a')
    a.href = url
    a.download = file.name || 'generated_image.png'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }

  return (
    <>
      <div className="generated-image-box" onClick={() => setPreviewOpen(true)}>
        <div className="generated-image-stage">
          {url && !failed ? (
            <img
              src={url}
              alt={file.name}
              className="generated-image-content"
              onLoad={(e) => {
                const img = e.currentTarget
                if (img.naturalWidth && img.naturalHeight) {
                  setDimensions({ width: img.naturalWidth, height: img.naturalHeight })
                }
              }}
              onError={() => setFailed(true)}
            />
          ) : loading ? (
            <div className="generated-image-loader">
              <LoaderCircle size={28} className="spin" />
              <span>Rendering image…</span>
            </div>
          ) : (
            <div className="generated-image-loader">
              <ImageIcon size={32} />
              <span>Failed to load image preview</span>
            </div>
          )}

          {/* Action Overlay */}
          <div className="generated-image-overlay">
            <div className="generated-image-meta">
              <span className="generated-image-title" title={file.name}>{file.name}</span>
              {dimensions && (
                <span className="generated-image-res">
                  {dimensions.width} × {dimensions.height}
                </span>
              )}
            </div>
            <div className="generated-image-actions">
              {file.path && (
                <button
                  type="button"
                  className="image-card-btn"
                  title="Copy file path"
                  onClick={handleCopyPath}
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copied ? 'Copied' : 'Path'}</span>
                </button>
              )}
              {url && (
                <button
                  type="button"
                  className="image-card-btn"
                  title="Download image"
                  onClick={handleDownload}
                >
                  <Download size={13} />
                  <span>Save</span>
                </button>
              )}
              <button
                type="button"
                className="image-card-btn primary"
                title="View full resolution"
                onClick={() => setPreviewOpen(true)}
              >
                <Maximize2 size={13} />
                <span>Zoom</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {previewOpen && (
        <ImagePreviewModal
          src={url}
          title={file.name}
          loading={loading}
          failed={failed && !loading}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </>
  )
}

export function MarkdownImage({ src, alt, ...rest }: ImgHTMLAttributes<HTMLImageElement>) {
  const [previewOpen, setPreviewOpen] = useState(false)
  if (!src) return null
  const label = alt?.trim() || 'Image'
  return (
    <>
      <button
        type="button"
        className="markdown-image-btn"
        aria-label={`Preview ${label}`}
        title={`Preview ${label}`}
        onClick={() => setPreviewOpen(true)}
      >
        <img src={src} alt={alt || ''} {...rest} />
      </button>
      {previewOpen && (
        <ImagePreviewModal src={src} title={label} onClose={() => setPreviewOpen(false)} />
      )}
    </>
  )
}

export function ChatAttachments({
  files,
  remove,
  status,
}: {
  files: Attachment[]
  remove?: (i: number) => void
  status?: string
}) {
  if (!files.length) return null
  return (
    <div className={`chat-attachments ${!remove ? 'has-generated-cards' : ''}`} aria-label={remove ? 'Draft attachments' : 'Message attachments'}>
      {files.map((file, i) =>
        file.mimeType.startsWith('image/') && file.id ? (
          remove ? (
            <ImageAttachmentRow
              key={`${file.id}:${i}`}
              file={file}
              messageStatus={status}
              onRemove={() => remove(i)}
            />
          ) : (
            <GeneratedImageCard
              key={`${file.id}:${i}`}
              file={file}
              messageStatus={status}
            />
          )
        ) : (
          <div className="chat-attachment" key={`${file.id || file.name}:${i}`}>
            <FileText size={17} />
            <span className="chat-attachment-name" title={file.name}>{file.name}</span>
            {remove && (
              <button
                type="button"
                className="attachment-remove"
                aria-label={`Remove ${file.name}`}
                onClick={() => remove(i)}
              >
                <X size={13} />
              </button>
            )}
          </div>
        ),
      )}
    </div>
  )
}
