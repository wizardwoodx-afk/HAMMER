import { A2UI_AGUI_EVENT_NAME, type A2uiActionCommand, type A2uiActionEnvelope } from '@shared/agui-a2ui'
import { AGUI_LIMITS } from './limits'
import { jsonByteLength, redactJson, redactText, truncate } from './sanitize'
import type { AgUiBridgeError, AgUiEvent, AgUiJsonValue } from './types'

/**
 * A2UI over the AG-UI bridge: the Agent-UI protocol's messages in, our
 * typed envelopes out, and the person's answer back as an inbound command.
 *
 * Pure mapping like the rest of the bridge: no socket, no DOM, no Electron.
 * The renderer's A2UI host (`src/renderer/src/app/components/a2ui/`) owns
 * rendering and full A2UI validation; this module owns the wire contract and
 * the bounds a message must survive before it is handed over.
 */

export type A2uiCarrierMapping =
  | { ok: true; event: AgUiEvent }
  | { ok: false; error: AgUiBridgeError }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function refuse(code: AgUiBridgeError['code'], message: string): A2uiCarrierMapping {
  return { ok: false, error: { code, message } }
}

/**
 * One A2UI server-to-client message as the AG-UI CUSTOM event that carries it.
 * The message must be a JSON object and fit the bridge's A2UI size cap; deeper
 * validation is the A2UI processor's job on the renderer side.
 */
export function a2uiMessageToAgUiEvent(raw: unknown): A2uiCarrierMapping {
  if (!isRecord(raw)) {
    return refuse('agui/malformed-envelope', 'An A2UI message must be a JSON object.')
  }
  const bytes = jsonByteLength(raw)
  if (bytes === null) {
    return refuse('agui/malformed-envelope', 'The A2UI message is not JSON-serializable.')
  }
  if (bytes > AGUI_LIMITS.maxA2uiMessageBytes) {
    return refuse(
      'agui/event-too-large',
      `The A2UI message is ${bytes} bytes; the limit is ${AGUI_LIMITS.maxA2uiMessageBytes}.`
    )
  }
  return {
    ok: true,
    event: { type: 'CUSTOM', name: 'selfimpulse.a2ui', value: { message: raw } }
  }
}

/**
 * The A2UI messages one AG-UI event carries. Only the CUSTOM carrier does;
 * every other event (including STATE_DELTA) yields none, because the AG-UI
 * state document is a projection of task data, not a channel for agent output.
 */
export function a2uiMessagesFromAgUiEvent(event: AgUiEvent): Record<string, unknown>[] {
  if (event.type !== 'CUSTOM' || event.name !== A2UI_AGUI_EVENT_NAME) return []
  return [event.value.message]
}

/** Wrap one rendered-surface action as the inbound command the bridge reads. */
export function a2uiActionToCommand(action: A2uiActionEnvelope, taskId: string): A2uiActionCommand {
  return { type: 'A2UI_ACTION', taskId, action }
}

/** Sorted-key JSON so the same context always produces the same text. */
function stableJson(value: AgUiJsonValue): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>
      return Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((key) => [key, record[key]])
      )
    }
    return item
  })
}

/**
 * The text the agent receives for one A2UI action: a fixed header, the three
 * ids that say where it came from, and the redacted, bounded form context.
 * Never the raw envelope, so nothing the surface holds can grow the turn
 * without limit or smuggle a credential into the model's context.
 */
export function formatA2uiActionText(action: A2uiActionEnvelope): string {
  const { name, surfaceId, sourceComponentId, context, userMessage } = action.action
  const lines = [
    `[A2UI action] ${truncate(redactText(name), 128)}`,
    `Surface: ${truncate(surfaceId, 128)}`,
    `Component: ${truncate(sourceComponentId, 256)}`
  ]
  if (typeof userMessage === 'string' && userMessage.length > 0) {
    lines.push(`Note: ${truncate(redactText(userMessage), AGUI_LIMITS.maxShortTextChars)}`)
  }
  lines.push(`Context: ${stableJson(redactJson(isRecord(context) ? context : {}))}`)
  return truncate(lines.join('\n'), AGUI_LIMITS.maxA2uiActionTextChars)
}
