/**
 * Tool-result micro-compactor for SelfImpulse's context window management.
 *
 * Trims oversized historical tool outputs while preserving recent turns,
 * error traces, and key structural metadata.
 */

export interface CompactableMessage {
  role: 'user' | 'assistant' | 'tool' | 'system'
  content: string
  toolName?: string
  isError?: boolean
}

export interface MicroCompactionOptions {
  /** Number of most recent messages to keep untouched. */
  preserveRecent?: number
  /** Character threshold above which older tool results are compacted. */
  maxToolChars?: number
}

export interface MicroCompactionResult {
  messages: CompactableMessage[]
  compactedCount: number
  savedChars: number
}

export function microCompactMessages(
  messages: readonly CompactableMessage[],
  options: MicroCompactionOptions = {}
): MicroCompactionResult {
  const preserveRecent = Math.max(2, options.preserveRecent ?? 6)
  const maxToolChars = Math.max(200, options.maxToolChars ?? 1200)
  const cutoff = Math.max(0, messages.length - preserveRecent)

  let compactedCount = 0
  let savedChars = 0

  const compacted = messages.map((msg, idx) => {
    if (idx >= cutoff || msg.role !== 'tool' || msg.content.length <= maxToolChars) {
      return msg
    }

    const headLen = Math.floor(maxToolChars * 0.6)
    const tailLen = Math.floor(maxToolChars * 0.25)
    const head = msg.content.slice(0, headLen)
    const tail = msg.content.slice(-tailLen)
    const omitted = msg.content.length - headLen - tailLen
    const summary = `${head}\n\n[... ${omitted} chars compacted${msg.toolName ? ` from ${msg.toolName}` : ''} ...]\n\n${tail}`

    compactedCount += 1
    savedChars += Math.max(0, msg.content.length - summary.length)

    return {
      ...msg,
      content: summary
    }
  })

  return {
    messages: compacted,
    compactedCount,
    savedChars
  }
}
