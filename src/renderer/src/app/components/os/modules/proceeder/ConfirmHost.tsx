/**
 * ConfirmHost — the renderer half of the confirmation round-trip.
 *
 * Subscribes to `bridge.onConfirm` (present only when the host wires the
 * channel), queues requests, shows the {@link ConfirmCard} with a live
 * countdown, and returns the answer through `bridge.answerConfirm`.
 *
 * The countdown is display + safety: main independently denies an
 * unanswered request when its countdown elapses. When this card reaches
 * zero it sends one best-effort deny and drops the card, so the operator is
 * never stuck looking at an expired prompt.
 */
import { useEffect, useRef, useState } from 'react'
import type { ProceederBridge } from './bridge'
import { ConfirmCard } from './ConfirmCard'
import type { ConfirmCardRequest } from './ConfirmCard'

export type ConfirmAnswerReason = 'human' | 'timeout'

export interface ConfirmHostProps {
  /** Needs only the optional round-trip members; a full bridge works too. */
  bridge: Pick<ProceederBridge, 'onConfirm' | 'answerConfirm'> | null
  /** Reported when sending an answer fails (the card is dropped anyway). */
  onError?: (message: string) => void
  /** Observational: one request was answered or expired. */
  onAnswered?: (request: ConfirmCardRequest, approved: boolean, reason: ConfirmAnswerReason) => void
  /** Injectable clock (ms) for deterministic countdown tests. */
  now?: () => number
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function ConfirmHost({ bridge, onError, onAnswered, now = Date.now }: ConfirmHostProps) {
  const [queue, setQueue] = useState<ConfirmCardRequest[]>([])
  const [secondsLeft, setSecondsLeft] = useState(0)
  const [busy, setBusy] = useState(false)
  const current = queue[0] ?? null
  const answeringRef = useRef(new Set<string>())

  useEffect(() => {
    const subscribe = bridge?.onConfirm
    if (!subscribe) return
    const unsubscribe = subscribe((request) => {
      setQueue((previous) =>
        previous.some((entry) => entry.id === request.id) ? previous : [...previous, request]
      )
    })
    return () => {
      try {
        unsubscribe()
      } catch {
        /* An unsubscribing bridge must not break the module. */
      }
    }
  }, [bridge])

  const answer = async (
    id: string,
    approved: boolean,
    reason: ConfirmAnswerReason = 'human'
  ): Promise<void> => {
    if (answeringRef.current.has(id)) return
    answeringRef.current.add(id)
    setBusy(true)
    const request = queue.find((entry) => entry.id === id)
    try {
      await bridge?.answerConfirm?.(id, approved)
      if (request) onAnswered?.(request, approved, reason)
    } catch (error) {
      onError?.(errorMessage(error))
    } finally {
      answeringRef.current.delete(id)
      setBusy(false)
      setQueue((previous) => previous.filter((entry) => entry.id !== id))
    }
  }
  const answerRef = useRef(answer)
  answerRef.current = answer

  useEffect(() => {
    if (!current) return
    const total =
      Number.isFinite(current.countdownSeconds) && current.countdownSeconds > 0
        ? Math.floor(current.countdownSeconds)
        : 0
    setSecondsLeft(total)
    // 0 means the main side waits indefinitely; the card says so.
    if (total <= 0) return
    const startedAt = now()
    const timer = setInterval(() => {
      const left = total - (now() - startedAt) / 1000
      setSecondsLeft(Math.max(0, left))
      if (left <= 0) {
        clearInterval(timer)
        void answerRef.current(current.id, false, 'timeout')
      }
    }, 250)
    return () => clearInterval(timer)
  }, [current, now])

  if (!current) return null
  return (
    <div className="pw-confirm-host">
      <ConfirmCard
        request={current}
        secondsLeft={secondsLeft}
        disabled={busy}
        onAnswer={(id, approved) => answer(id, approved)}
      />
      {queue.length > 1 ? (
        <p className="pw-confirm-host__queue" role="status">
          {queue.length - 1} more confirmation{queue.length - 1 === 1 ? '' : 's'} waiting
        </p>
      ) : null}
    </div>
  )
}
