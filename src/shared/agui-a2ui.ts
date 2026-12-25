/**
 * The A2UI-over-AG-UI wire contract.
 *
 * A2UI (Agent-to-User Interface) is the open Agent-UI protocol an agent
 * speaks to describe an interface as JSON data. AG-UI is the event stream this
 * app already bridges (`src/main/agent/agui/`). AG-UI's extension point for
 * vendor payloads is the CUSTOM event, so one A2UI server-to-client message
 * travels as:
 *
 *   { type: 'CUSTOM', name: 'selfimpulse.a2ui', value: { message: <A2UI> } }
 *
 * The person's answer travels the other way as an A2UI action message wrapped
 * in the bridge's A2UI_ACTION command. It is deliberately not carried in
 * STATE_DELTA: the AG-UI state document is a projection of task data with its
 * own schema, and Agent UI is agent output, not task state.
 */

/** AG-UI CUSTOM event name that carries one A2UI server-to-client message. */
export const A2UI_AGUI_EVENT_NAME = 'selfimpulse.a2ui'

/** The AG-UI envelope that carries one A2UI server-to-client message. */
export type A2uiAgUiCarrierEvent = {
  type: 'CUSTOM'
  name: typeof A2UI_AGUI_EVENT_NAME
  value: { message: Record<string, unknown> }
}

/** One renderer-to-agent A2UI action, as the A2UI protocol defines it. */
export type A2uiActionEnvelope = {
  version: '1.0'
  action: {
    name: string
    surfaceId: string
    sourceComponentId: string
    timestamp: string
    context: Record<string, unknown>
    userMessage?: string
  }
}

/** The bridge command that carries an A2UI action back to the agent. */
export type A2uiActionCommand = {
  type: 'A2UI_ACTION'
  taskId: string
  action: A2uiActionEnvelope
}
