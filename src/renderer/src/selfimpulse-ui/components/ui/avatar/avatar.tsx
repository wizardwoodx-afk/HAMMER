import { forwardRef, useMemo } from 'react'
import { cn } from '../../../lib/cn'

/**
 * SelfImpulse — Avatar.
 *
 * Identity tile: initials set in the sans over a deterministic
 * tone derived from the name hash (same person, same color, every
 * render — no flicker across theme morphs because the hue rides on
 * the accent, not a raw hex). Optional image with graceful fallback
 * to those initials, an optional status dot on the shoulder, and an
 * overlapping `AvatarGroup` with the classic +n tail.
 */

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg'
export type AvatarStatus = 'online' | 'away' | 'busy' | 'offline'

export interface AvatarProps {
  /** Display name — seeds initials + tone. */
  name: string
  /** Square image URL; falls back to initials on error or absence. */
  src?: string
  /** Explicit initials override (`'SI'`), else derived from name. Default: derived. */
  initials?: string
  size?: AvatarSize
  /** Presence dot on the bottom-right shoulder. Omit to hide. */
  status?: AvatarStatus
  className?: string
}

const SIZE_CLASS: Record<AvatarSize, string> = {
  xs: 'h-5 w-5 text-[8px]',
  sm: 'h-6.5 w-6.5 text-[9px]',
  md: 'h-8 w-8 text-[11px]',
  lg: 'h-10 w-10 text-[13px]'
}

const STATUS_DOT: Record<AvatarSize, string> = {
  xs: 'h-1.5 w-1.5',
  sm: 'h-2 w-2',
  md: 'h-2.5 w-2.5',
  lg: 'h-3 w-3'
}

const STATUS_COLOR: Record<AvatarStatus, string> = {
  online: 'bg-status-success',
  away: 'bg-status-warning',
  busy: 'bg-status-danger',
  offline: 'bg-ink-faint'
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0]?.slice(0, 2).toUpperCase() ?? '?'
  return `${parts[0]?.[0] ?? ''}${parts[parts.length - 1]?.[0] ?? ''}`.toUpperCase()
}

function toneOf(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0
  }
  const bucket = Math.abs(hash) % 4
  return [
    'bg-accent-soft text-accent',
    'bg-surface-sunken text-ink-secondary',
    'bg-accent text-on-accent',
    'bg-surface-raised text-ink'
  ][bucket] as string
}

export const Avatar = forwardRef<HTMLSpanElement, AvatarProps>(function Avatar(
  { name, src, initials, size = 'md', status, className },
  ref
) {
  const resolvedInitials = useMemo(() => initials ?? initialsOf(name), [initials, name])
  const tone = useMemo(() => toneOf(name), [name])

  return (
    <span
      ref={ref}
      data-testid="avatar"
      data-size={size}
      title={name}
      className={cn('relative inline-flex shrink-0 select-none', className)}
    >
      <span
        className={cn(
          'flex items-center justify-center overflow-hidden rounded-pill font-sans font-semibold tracking-[0.02em]',
          SIZE_CLASS[size],
          src === undefined && tone
        )}
      >
        {src !== undefined ? (
          <img
            src={src}
            alt={name}
            data-testid="avatar-image"
            className="h-full w-full object-cover"
            onError={(event) => {
              const target = event.currentTarget
              target.style.display = 'none'
              target.parentElement?.classList.remove(...tone.split(' '))
            }}
          />
        ) : (
          resolvedInitials
        )}
      </span>
      {status !== undefined ? (
        <span
          aria-label={`Status: ${status}`}
          role="img"
          data-testid="avatar-status"
          className={cn(
            'absolute -bottom-0.5 -right-0.5 rounded-pill border-2 border-canvas',
            STATUS_DOT[size],
            STATUS_COLOR[status]
          )}
        />
      ) : null}
    </span>
  )
})

/* ------------------------------------------------------------- group ------ */

export interface AvatarGroupProps {
  /** Rendered when the group exceeds `max`. */
  overflowLabel?: (count: number) => string
  /** Members to stack; each is an AvatarProps minus className. */
  members: Array<{ name: string; src?: string; status?: AvatarStatus }>
  /** Hard cap before the +n tile. Default 4. */
  max?: number
  size?: AvatarSize
  className?: string
}

export const AvatarGroup = forwardRef<HTMLSpanElement, AvatarGroupProps>(function AvatarGroup(
  { members, max = 4, size = 'md', overflowLabel, className },
  ref
) {
  const visible = members.slice(0, max)
  const hidden = Math.max(0, members.length - visible.length)

  return (
    <span
      ref={ref}
      data-testid="avatar-group"
      className={cn('flex items-center', className)}
      role="group"
      aria-label={`${members.length} members`}
    >
      {visible.map((member, index) => (
        <span
          key={member.name}
          className={cn(
            'rounded-pill ring-2 ring-canvas',
            index > 0 && '-ml-2'
          )}
          style={{ zIndex: visible.length - index }}
        >
          <Avatar name={member.name} src={member.src} status={member.status} size={size} />
        </span>
      ))}
      {hidden > 0 ? (
        <span
          data-testid="avatar-overflow"
          className={cn(
            '-ml-2 flex items-center justify-center rounded-pill bg-surface-sunken font-mono text-[10.5px] tabular-nums text-ink-secondary ring-2 ring-canvas',
            SIZE_CLASS[size]
          )}
          title={overflowLabel ? overflowLabel(hidden) : `${hidden} more`}
        >
          +{hidden}
        </span>
      ) : null}
    </span>
  )
})
