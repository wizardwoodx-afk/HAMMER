/**
 * JournalReplay — the run-journal door in the Proceeder module.
 *
 * Loads the hash-chained journal from main through the optional
 * `bridge.getJournal(limit)` channel and hands it to {@link ReplayViewer}.
 * When the channel is not wired the section says so with a typed message
 * instead of pretending to have data.
 */
import { useState } from 'react'
import type { JournalEntryLike, ProceederBridge } from './bridge'
import { ReplayViewer } from './ReplayViewer'
import { AlertIcon, TerminalIcon } from './icons'

export interface JournalReplayProps {
  bridge: Pick<ProceederBridge, 'getJournal'> | null
  /** Newest entries kept; main caps at the latest `limit` entries. */
  limit?: number
  /** Preloaded entries (standalone/tests) start the viewer open. */
  initialEntries?: readonly JournalEntryLike[]
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function JournalReplay({ bridge, limit = 200, initialEntries }: JournalReplayProps) {
  const [entries, setEntries] = useState<JournalEntryLike[] | null>(
    initialEntries ? [...initialEntries] : null
  )
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = async (): Promise<void> => {
    const getJournal = bridge?.getJournal
    if (!getJournal) {
      setError(
        'Journal replay needs the Electron bridge (proceeder:get-journal). Open Proceeder in the desktop shell.'
      )
      return
    }
    setLoading(true)
    setError(null)
    try {
      const loaded = await getJournal(limit)
      const list = Array.isArray(loaded) ? loaded : []
      setEntries(list)
      setSelectedSeq((previous) => {
        if (previous !== null && list.some((entry) => entry.seq === previous)) return previous
        return list.length > 0 ? (list[list.length - 1] as JournalEntryLike).seq : null
      })
    } catch (loadError) {
      setError(errorMessage(loadError))
    } finally {
      setLoading(false)
    }
  }

  if (entries !== null) {
    return (
      <div className="pw-journal">
        <div className="pw-journal__actions">
          <button type="button" className="pw-button pw-button--small" disabled={loading} onClick={() => void load()}>
            <TerminalIcon size={14} />
            {loading ? 'Loading…' : 'Refresh journal'}
          </button>
          {error ? (
            <span className="pw-journal__error" role="alert">
              <AlertIcon size={14} />
              {error}
            </span>
          ) : null}
        </div>
        <ReplayViewer
          entries={entries}
          selectedSeq={selectedSeq}
          onSelect={setSelectedSeq}
          onClose={() => {
            setEntries(null)
            setSelectedSeq(null)
            setError(null)
          }}
        />
      </div>
    )
  }

  return (
    <section className="pw-journal" aria-label="Journal replay">
      <div className="pw-journal__actions">
        <button
          type="button"
          className="pw-button"
          disabled={loading}
          onClick={() => void load()}
        >
          <TerminalIcon size={14} />
          {loading ? 'Loading…' : 'Open past runs'}
        </button>
        <span className="pw-journal__hint">
          Go back through each one, step by step
        </span>
      </div>
      {error ? (
        <p className="pw-journal__error" role="alert">
          <AlertIcon size={14} />
          {error}
        </p>
      ) : null}
    </section>
  )
}
