import { forwardRef, useCallback, useEffect, useRef } from 'react'
import { useReducedMotion } from 'framer-motion'
import { cn } from '../../../lib/cn'
import { mergeRefs } from '../../_shared'
import { makeIcon, CheckIcon, ShieldIcon, XIcon } from '../../icons'

/**
 * SelfImpulse — HITLApprovalCard.
 *
 * The human-in-the-loop gate: when the agent wants to act and policy
 * says a person must decide, this card lands in the transcript and
 * blocks the run until a decision arrives. The note travels with the
 * decision — `onApprove(data)` receives the note (edited or as
 * proposed), `onReject(reason?)` receives it too when it was editable,
 * so the human can steer with words on either door.
 *
 * Design ancestor: CopilotKit's HITL pattern — a tool call that
 * `renderAndWaitForResponse`s an approval surface into the chat and
 * resumes the run only after `respond()`. The keyboard contract is the
 * part users feel most: Enter approves, Escape rejects — but ONLY
 * while focus is inside the card (the listeners live on `document` and
 * check containment), so typing in the composer below never triggers a
 * decision. Enter on the buttons is left to the native click path
 * (guarded against double-firing), and Shift+Enter still makes a
 * newline in the note.
 *
 * `pending` is the in-flight state after a decision was sent: both
 * buttons disable, the spinner replaces the check, and the keyboard
 * contract goes inert — a double-Enter must never double-send. The SELFIMPULSE
 * bug where an impatient keypress approves twice is designed out by
 * gating every entry point on the same flag.
 */

/** The pending-state spinner glyph — locally authored (no console glyph fits). */
const LoaderCircleIcon = makeIcon('LoaderCircle', { d: ['M21 12a9 9 0 1 1-9-9'] })

export interface HITLApprovalCardProps {
  /** Gate title — what the agent is asking to do. */
  title: string
  /** The request summary shown under the title. */
  summary: string
  /**
   * The proposed note: seeds the editable textarea, or renders as the
   * read-only payload when `editable` is false. It is the value
   * `onApprove` receives (edited, when editable).
   */
  defaultInput?: string
  /** Render the note as an editable textarea instead of read-only text. */
  editable?: boolean
  /**
   * Fires on approval. Receives the note — the current textarea value
   * when editable, `defaultInput` otherwise ('' when neither exists).
   */
  onApprove?: (data: string) => void
  /**
   * Fires on rejection. Receives the note as the reason when it was
   * editable and non-empty; `undefined` otherwise (read-only gates
   * pass no reason — the host already holds the proposed note).
   */
  onReject?: (reason?: string) => void
  /** In-flight state after a decision: buttons disable, spinner shows, keyboard goes inert. */
  pending?: boolean
  /** Layout-only class pass-through. */
  className?: string
}

export const HITLApprovalCard = forwardRef<HTMLDivElement, HITLApprovalCardProps>(
  function HITLApprovalCard(
    { title, summary, defaultInput, editable = false, onApprove, onReject, pending = false, className },
    ref
  ) {
    const reduced = useReducedMotion() ?? false
    const rootRef = useRef<HTMLDivElement | null>(null)
    const noteRef = useRef<HTMLTextAreaElement | null>(null)
    // The keydown listener needs the live root node; the forwarded ref
    // must land on the same node. One stable callback feeds both.
    const setRoot = useCallback((node: HTMLDivElement | null): void => {
      rootRef.current = node
    }, [])

    /** The current note: the textarea's live value, or the proposed payload. */
    const readNote = useCallback(
      (): string => (editable ? (noteRef.current?.value ?? '') : (defaultInput ?? '')),
      [editable, defaultInput]
    )

    const approve = useCallback((): void => {
      if (pending) return
      onApprove?.(readNote())
    }, [pending, onApprove, readNote])

    const reject = useCallback((): void => {
      if (pending) return
      if (editable) {
        const note = noteRef.current?.value ?? ''
        onReject?.(note.trim().length > 0 ? note : undefined)
        return
      }
      onReject?.(undefined)
    }, [pending, onReject, editable])

    // Enter approves / Escape rejects — only while focus is inside the
    // card. The listener lives on document (it must observe keys from
    // any inner element); containment is checked per event.
    useEffect(() => {
      const handleKeydown = (event: KeyboardEvent): void => {
        if (pending || event.defaultPrevented) return
        const root = rootRef.current
        if (root === null || !(event.target instanceof Node) || !root.contains(event.target)) {
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          reject()
          return
        }
        if (event.key === 'Enter') {
          // Buttons handle Enter natively (click) — handling it here
          // too would double-fire the same decision.
          if (event.target instanceof HTMLButtonElement) return
          // Shift+Enter keeps its textarea meaning: a newline.
          if (event.shiftKey) return
          event.preventDefault()
          approve()
        }
      }
      document.addEventListener('keydown', handleKeydown)
      return (): void => {
        document.removeEventListener('keydown', handleKeydown)
      }
    }, [approve, reject, pending])

    return (
      <div
        ref={mergeRefs(setRoot, ref)}
        data-testid="hitl-approval"
        data-pending={pending ? 'true' : undefined}
        role="group"
        aria-label={title}
        className={cn('w-full min-w-0 rounded-lg border border-line bg-surface', className)}
      >
        <header className="flex items-center gap-2 border-b border-line px-3 py-2">
          <ShieldIcon size={13} className="shrink-0 text-status-warning" aria-hidden="true" />
          <p data-testid="hitl-approval-title" className="m-0 min-w-0 truncate text-[13px] font-medium text-ink">
            {title}
          </p>
        </header>
        <div className="flex min-w-0 flex-col gap-2.5 px-3 py-2.5">
          <p className="m-0 text-[12.5px] leading-[1.6] text-ink-secondary">{summary}</p>
          {defaultInput !== undefined ? (
            editable ? (
              <textarea
                ref={noteRef}
                data-testid="hitl-approval-input"
                aria-label="Decision note"
                defaultValue={defaultInput}
                disabled={pending}
                className={cn(
                  'min-h-[64px] w-full resize-y rounded-sm border border-line bg-canvas px-2.5 py-2',
                  'font-mono text-[12px] leading-[1.6] text-ink-secondary',
                  'placeholder:text-ink-faint',
                  'transition-colors duration-150 ease-state focus:border-line-strong focus:outline-none',
                  'disabled:cursor-not-allowed disabled:opacity-50'
                )}
              />
            ) : (
              <div
                data-testid="hitl-approval-input"
                className={cn(
                  'w-full whitespace-pre-wrap break-words rounded-sm border border-line bg-surface-sunken',
                  'px-2.5 py-2 font-mono text-[12px] leading-[1.6] text-ink-secondary'
                )}
              >
                {defaultInput}
              </div>
            )
          ) : null}
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="hitl-approval-approve"
              disabled={onApprove === undefined || pending}
              data-pending={pending ? 'true' : undefined}
              onClick={approve}
              className={cn(
                'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-sm border border-transparent',
                'bg-accent px-3 text-[12px] font-medium text-on-accent',
                'transition-colors duration-150 ease-state hover:bg-accent-active',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
                'disabled:cursor-not-allowed disabled:opacity-50'
              )}
            >
              {pending ? (
                <LoaderCircleIcon size={13} className={reduced ? undefined : 'animate-spin'} />
              ) : (
                <CheckIcon size={13} />
              )}
              Approve
            </button>
            <button
              type="button"
              data-testid="hitl-approval-reject"
              disabled={onReject === undefined || pending}
              onClick={reject}
              className={cn(
                'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-sm border border-line',
                'px-3 text-[12px] font-medium text-status-danger',
                'transition-colors duration-150 ease-state hover:bg-status-danger/10',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
                'disabled:cursor-not-allowed disabled:opacity-50'
              )}
            >
              <XIcon size={13} />
              Reject
            </button>
          </div>
        </div>
        <footer className="flex items-center gap-2 border-t border-line px-3 py-1.5">
          <span
            aria-hidden="true"
            data-testid="hitl-approval-status-dot"
            data-pending={pending ? 'true' : undefined}
            className={cn(
              'h-1.5 w-1.5 shrink-0 rounded-pill bg-status-warning',
              !pending && !reduced && 'animate-pulse'
            )}
          />
          <span
            data-testid="hitl-approval-status"
            className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint"
          >
            {pending ? 'resolving decision…' : 'awaiting human decision'}
          </span>
        </footer>
      </div>
    )
  }
)
