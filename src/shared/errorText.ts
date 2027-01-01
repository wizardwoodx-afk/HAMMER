/**
 * Provider error humanization — one place that turns wire-shaped provider
 * failures into sentences a person can act on.
 *
 * Raw provider failures arrive as `provider 400: {"error":{...}}` strings
 * (the backend core wraps HTTP status + body verbatim). Rendered as-is,
 * the thread fills with JSON noise repeated per retry (observed live:
 * the same 400 dumped three times). This function extracts the provider's
 * own message, special-cases the common actionable shapes, and never
 * lets raw JSON reach the UI through this path.
 */

/**
 * The stable prefix every sensitivity-routing block carries. The gate in the
 * main process builds its message from it and the renderer recognises it to
 * offer the real next steps (local model, model settings, remove the
 * material) instead of a dead end.
 */
export const SENSITIVITY_BLOCK_MARKER = 'Sensitivity routing blocked';

/** True when an error text is a sensitivity-routing block. */
export function isSensitivityBlockMessage(raw: string): boolean {
  return String(raw ?? '').toLowerCase().includes(SENSITIVITY_BLOCK_MARKER.toLowerCase());
}

export function humanizeProviderErrorText(raw: string): string {
  const trimmed = String(raw || '')
    .trim()
    .replace(/^(Home|Work) stopped:\s*/i, '')
  /* the planner asked for a structured plan and the model answered with
     something else: the stage name and the parser's complaint help nobody */
  if (/^planner gateway call failed/i.test(trimmed) && /invalid_output/i.test(trimmed)) {
    return "The model's answer couldn't be turned into a plan. Try again, or choose a stronger model for this agent."
  }
  const match = /^provider (\d{3}):\s*([\s\S]+)$/.exec(trimmed)
  if (!match) return trimmed
  const code = match[1]!
  let message = match[2]!.trim()
  try {
    const parsed = JSON.parse(message) as { error?: { message?: unknown }; message?: unknown }
    const inner = parsed?.error?.message ?? parsed?.message
    if (typeof inner === 'string' && inner.trim()) message = inner.trim()
  } catch {
    /* not JSON — keep the trailing text as the message */
  }
  if (/does not support completions/i.test(message)) {
    const model = /Model '([^']+)'/.exec(message)?.[1]
    return `Model${model ? ` “${model}”` : ''} can't answer chats — it only supports completions. Pick a chat model and try again.`
  }
  if (message.startsWith('{')) return `Provider rejected the request (${code}).`
  return `Provider error ${code}: ${message}`
}
