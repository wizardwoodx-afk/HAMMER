/**
 * Size bounds for the bridge.
 *
 * Every value is a ceiling on what one envelope may carry or what one field
 * may hold. They exist so a task with a 40 MB transcript, a tool result that is
 * a whole file, or a client that posts a 500 MB "message" can never turn into
 * an unbounded allocation or an accidental egress of file contents.
 */
export const AGUI_LIMITS = {
  /** One inbound command envelope, serialized. */
  maxCommandBytes: 64 * 1024,
  /** One outbound AG-UI event, serialized. */
  maxEventBytes: 256 * 1024,
  /** One TEXT_MESSAGE_CONTENT / REASONING_MESSAGE_CONTENT delta; longer text is split. */
  maxTextDeltaChars: 8 * 1024,
  /** Serialized tool arguments carried in one TOOL_CALL_ARGS. */
  maxToolArgsChars: 16 * 1024,
  /** Tool output or error carried in one TOOL_CALL_RESULT. */
  maxToolResultChars: 8 * 1024,
  /** Any id we mint or forward. */
  maxIdChars: 256,
  /** One approval title / summary / option string. */
  maxShortTextChars: 512,
  maxSummaryChars: 2 * 1024,
  maxLongTextChars: 8 * 1024,
  /** A sub-agent instruction is useful but is not the whole prompt. */
  maxInstructionChars: 1 * 1024,
  /** Options offered on one approval question. */
  maxApprovalOptions: 32,
  /** Messages accepted in one RUN_INPUT (the whole history may be echoed back). */
  maxRunInputMessages: 200,
  /** Resume entries accepted in one RUN_INPUT. */
  maxResumeEntries: 64,
  /** Forwarded user text in one command. */
  maxCommandTextChars: 64 * 1024,
  /** One A2UI server-to-client message carried in a CUSTOM event. */
  maxA2uiMessageBytes: 128 * 1024,
  /** The action context one A2UI surface sends back. */
  maxA2uiActionContextBytes: 8 * 1024,
  /** The agent-facing text one A2UI action becomes. */
  maxA2uiActionTextChars: 4 * 1024,
  /** Items/keys kept when redacting a tool argument tree. */
  maxRedactedItems: 100,
  maxRedactedKeys: 100,
  maxRedactedDepth: 8,
  /** One redacted string leaf inside a tool argument tree. */
  maxRedactedStringChars: 2 * 1024
} as const
