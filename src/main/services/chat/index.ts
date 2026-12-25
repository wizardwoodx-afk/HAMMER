/** Chat service and frame protocol public surface. */
export {
  createChatService,
  type ChatRecord,
  type ChatRequest,
  type ChatResponse,
  type ChatRole,
  type ChatServiceOptions,
  type ChatStore,
  type CompleteResponder,
  type ConversationSummary,
  type EngineError,
  type GatewayStreamEvent,
  type Millis,
  type PersistentChatService,
  type Result,
  type StoredConversation,
  type StoredMessage,
  type StreamInput,
  type StreamResponder,
  type TokenUsage
} from './chatService'

export {
  CHAT_EVENTS,
  CHAT_LIMITS,
  decodeBlock,
  decodeFrame,
  decodeStream,
  encodeComment,
  encodeFrame,
  encodeHeartbeat,
  isChatFrame,
  type ChatDeltaData,
  type ChatDoneData,
  type ChatErrorData,
  type ChatEventName,
  type ChatFrame,
  type ChatStartData,
  type ChatStopData,
  type ChatToolData,
  type ChatUsageData
} from './sse'
