import type { JournalEntryLike } from './bridge'
import { XIcon } from './icons'

export interface ReplayViewerProps {
  entries: readonly JournalEntryLike[]
  /** Sequence number of the inspected entry. Null/undefined shows no detail yet. */
  selectedSeq?: number | null
  onSelect: (seq: number) => void
  onClose: () => void
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** Tape timestamp for a journal `at` value. Tolerates non-numeric runtime values. */
export function formatJournalTime(at: unknown): string {
  if (typeof at === 'number' && Number.isFinite(at)) {
    const date = new Date(at)
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }
  if (typeof at === 'string' && at.trim()) return at.trim()
  return '--:--:--'
}

/** Display label for an entry; entries without a label show their kind. */
export function journalEntryLabel(entry: JournalEntryLike): string {
  return entry.label?.trim() ? entry.label : entry.kind
}

function stringifyCommand(command: unknown): string {
  if (command === null || command === undefined) return ''
  if (typeof command === 'string') return command
  try {
    return JSON.stringify(command, null, 2) ?? String(command)
  } catch {
    return String(command)
  }
}

/**
 * The raw command line exactly as stored in the journal (secret-free: main
 * redacts before writing). Falls back to the structured command when no raw
 * line was recorded.
 */
export function journalEntryCommand(entry: JournalEntryLike): string {
  if (entry.raw?.trim()) return entry.raw
  return stringifyCommand(entry.command)
}

function prevLinkText(
  selected: JournalEntryLike,
  previous: JournalEntryLike | undefined
): string {
  if (!previous) return 'First recorded entry · no previous entry'
  if (selected.prev && previous.hash && selected.prev === previous.hash) {
    return `Previous entry ${previous.seq} · hash linked`
  }
  if (selected.prev) return `Previous entry ${previous.seq} · prev hash present`
  return `Previous entry ${previous.seq}`
}

/**
 * Flight-recorder replay of the journal: a mono tape list on the left and the
 * selected entry on the right. Props-injected only — this component makes no
 * bridge assumption. Journal entries store no images, so step entries carry a
 * quiet note saying screenshots are not stored here.
 */
export function ReplayViewer({ entries, selectedSeq, onSelect, onClose }: ReplayViewerProps) {
  const selectedPosition = entries.findIndex(
    (entry) => selectedSeq !== null && selectedSeq !== undefined && entry.seq === selectedSeq
  )
  const selected = selectedPosition >= 0 ? entries[selectedPosition] : undefined
  const previous = selected && selectedPosition > 0 ? entries[selectedPosition - 1] : undefined
  const commandText = selected ? journalEntryCommand(selected) : ''

  return (
    <section className="pw-replay" aria-label="Journal replay">
      <div className="pw-replay__header">
        <h3 className="pw-replay__title">
          Journal replay
          <span className="pw-replay__count">{entries.length === 1 ? '1 entry' : `${entries.length} entries`}</span>
        </h3>
        <button
          type="button"
          className="pw-button pw-button--small"
          aria-label="Close journal replay"
          onClick={onClose}
        >
          <XIcon size={14} />
          Close
        </button>
      </div>

      {entries.length === 0 ? (
        <p className="pw-replay__empty">No journal entries yet. Run a task and its steps are written here</p>
      ) : (
        <div className="pw-replay__body">
          <ol className="pw-replay__list" aria-label="Journal entries">
            {entries.map((entry) => {
              const isSelected = selected !== undefined && entry.seq === selected.seq
              const label = journalEntryLabel(entry)
              return (
                <li key={entry.seq} className="pw-replay__item">
                  <button
                    type="button"
                    className={`pw-replay__row${isSelected ? ' pw-replay__row--selected' : ''}`}
                    aria-label={`Entry ${entry.seq}, ${entry.kind}, ${label}`}
                    aria-current={isSelected || undefined}
                    onClick={() => onSelect(entry.seq)}
                  >
                    <span className="pw-replay__seq">{entry.seq}</span>
                    <span className="pw-replay__time">{formatJournalTime(entry.at)}</span>
                    <span className="pw-replay__kind">{entry.kind}</span>
                    <span className="pw-replay__label">{label}</span>
                  </button>
                </li>
              )
            })}
          </ol>

          <div className="pw-replay__detail" aria-label="Journal entry detail">
            {selected ? (
              <>
                <h4 className="pw-replay__detail-title">
                  <span className="pw-replay__detail-seq">#{selected.seq}</span>
                  {journalEntryLabel(selected)}
                </h4>

                <div className="pw-replay__field">
                  <span className="pw-replay__field-label">Kind</span>
                  <span className="pw-replay__field-value">{selected.kind}</span>
                </div>
                <div className="pw-replay__field">
                  <span className="pw-replay__field-label">Time</span>
                  <span className="pw-replay__field-value pw-replay__field-value--mono">
                    {formatJournalTime(selected.at)}
                  </span>
                </div>
                {selected.task?.trim() ? (
                  <div className="pw-replay__field">
                    <span className="pw-replay__field-label">Task</span>
                    <span className="pw-replay__field-value">{selected.task}</span>
                  </div>
                ) : null}
                {selected.outcome?.trim() ? (
                  <div className="pw-replay__field">
                    <span className="pw-replay__field-label">Outcome</span>
                    <span className="pw-replay__field-value">{selected.outcome}</span>
                  </div>
                ) : null}
                {selected.detail?.trim() ? (
                  <div className="pw-replay__field">
                    <span className="pw-replay__field-label">Detail</span>
                    <span className="pw-replay__field-value">{selected.detail}</span>
                  </div>
                ) : null}

                <div className="pw-replay__field">
                  <span className="pw-replay__field-label">Raw command</span>
                  {commandText ? (
                    <pre className="pw-replay__command">{commandText}</pre>
                  ) : (
                    <span className="pw-replay__field-value">No raw command stored for this entry</span>
                  )}
                </div>

                <div className="pw-replay__field">
                  <span className="pw-replay__field-label">Hash</span>
                  <span className="pw-replay__hash">
                    {selected.hash?.trim() ? selected.hash : 'No hash stored for this entry'}
                  </span>
                </div>

                <p className="pw-replay__link">{prevLinkText(selected, previous)}</p>

                {selected.kind === 'step' ? (
                  <p className="pw-replay__note">screenshots are not stored in the journal</p>
                ) : null}
              </>
            ) : (
              <p className="pw-replay__hint">Select an entry to inspect it</p>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
