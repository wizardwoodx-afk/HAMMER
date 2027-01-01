import { forwardRef } from 'react'
import { cn } from '../../../lib/cn'
import { formatBytes } from '../../../physics/format'
import { ArchiveIcon, CodeIcon, FileJsonIcon, FileTextIcon, ImageIcon, XIcon } from '../../icons'

/**
 * SelfImpulse — Attachment.
 *
 * The file chip used by the composer and the run inspector: kind
 * glyph, name that truncates (never overflows — SELFIMPULSE bug 04),
 * tabular byte size, and an optional progress state for uploads.
 * Progress is a hairline bar; completion swaps to the checkmark dot.
 */

export type AttachmentKind = 'auto' | 'image' | 'code' | 'document' | 'data' | 'archive'

export interface AttachmentProps {
  /** File name to display. */
  name: string
  /** Size in bytes — formatted tabularly (`1.2 MB`). */
  size?: number
  /** Forces the glyph; `auto` infers from the extension. Default 'auto'. */
  kind?: AttachmentKind
  /** Upload/analysis progress 0..1 — renders the hairline progress rail. */
  progress?: number
  /** Reports the remove intent. Omit to hide the affordance. */
  onRemove?: () => void
  /** Compact form for dense lists. Default 'md'. */
  density?: 'md' | 'compact'
  className?: string
}

const EXTENSION_KIND: Record<string, Exclude<AttachmentKind, 'auto'>> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', avif: 'image',
  ts: 'code', tsx: 'code', js: 'code', jsx: 'code', json: 'data', py: 'code', rs: 'code', go: 'code',
  css: 'code', html: 'code', sh: 'code', yaml: 'data', toml: 'data', csv: 'data', sql: 'code',
  md: 'document', txt: 'document', pdf: 'document', doc: 'document', docx: 'document',
  zip: 'archive', tar: 'archive', gz: 'archive', rar: 'archive'
}

function inferKind(name: string): Exclude<AttachmentKind, 'auto'> {
  const extension = name.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : ''
  return EXTENSION_KIND[extension] ?? 'document'
}

function GlyphFor(kind: Exclude<AttachmentKind, 'auto'>): React.ReactNode {
  switch (kind) {
    case 'image':
      return <ImageIcon size={14} />
    case 'code':
      return <CodeIcon size={14} />
    case 'data':
      return <FileJsonIcon size={14} />
    case 'archive':
      return <ArchiveIcon size={14} />
    default:
      return <FileTextIcon size={14} />
  }
}

const KIND_TINT: Record<Exclude<AttachmentKind, 'auto'>, string> = {
  image: 'text-accent',
  code: 'text-accent',
  data: 'text-accent',
  archive: 'text-accent',
  document: 'text-ink-faint'
}

export const Attachment = forwardRef<HTMLDivElement, AttachmentProps>(function Attachment(
  { name, size, kind = 'auto', progress, onRemove, density = 'md', className },
  ref
) {
  const resolvedKind = kind === 'auto' ? inferKind(name) : kind
  const hasProgress = typeof progress === 'number' && Number.isFinite(progress)
  const isComplete = hasProgress && (progress as number) >= 1

  return (
    <div
      ref={ref}
      data-testid="attachment"
      data-kind={resolvedKind}
      data-state={hasProgress ? (isComplete ? 'complete' : 'uploading') : 'idle'}
      className={cn(
        'group/attachment relative flex items-center gap-2.5 border border-line bg-surface',
        density === 'compact' ? 'px-2 py-1.5' : 'px-3 py-2',
        'max-w-full overflow-hidden rounded-md',
        className
      )}
    >
      <span aria-hidden="true" className={cn('shrink-0', KIND_TINT[resolvedKind])}>
        {GlyphFor(resolvedKind)}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-medium text-ink" title={name}>
          {name}
        </p>
        {size !== undefined ? (
          <p className="font-mono text-[10.5px] tabular-nums text-ink-faint">{formatBytes(size)}</p>
        ) : null}
      </div>
      {hasProgress && !isComplete ? (
        <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-ink-secondary">
          {Math.round((progress as number) * 100)}%
        </span>
      ) : null}
      {isComplete ? (
        <span aria-hidden="true" className="shrink-0 font-mono text-[10.5px] text-status-success">
          done
        </span>
      ) : null}
      {onRemove !== undefined ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${name}`}
          data-testid="attachment-remove"
          className={cn(
            'shrink-0 cursor-pointer rounded-xs p-1 text-ink-faint opacity-0',
            'transition-opacity duration-150 ease-state hover:text-ink',
            'focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
            'group-hover/attachment:opacity-100'
          )}
        >
          <XIcon size={12} />
        </button>
      ) : null}
      {hasProgress && !isComplete ? (
        <span
          aria-hidden="true"
          data-testid="attachment-progress"
          className="absolute bottom-0 left-0 h-px bg-accent transition-[width] duration-300 ease-state"
          style={{ width: `${Math.min(1, Math.max(0, progress as number)) * 100}%` }}
        />
      ) : null}
    </div>
  )
})
