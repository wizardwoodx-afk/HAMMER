// Public barrel for generic external-integration abstractions.
//
// No vendor SDKs, no transport and no credentials are part of this module.
// Hosts supply operation handlers, secrets and persistence.

export {
  AUTH_KINDS,
  CONNECTION_STATUSES,
  domainError,
  err,
  normalizeScopes,
  ok,
  tokenIsFresh,
} from './types';
export type {
  AuthKind,
  ConnectionRecord,
  ConnectionStatus,
  Connector,
  ConnectorDescriptor,
  ConnectorOp,
  DomainError,
  ErrorCode,
  Err,
  JsonObject,
  Millis,
  Ok,
  Result,
  SyncCursor,
  TokenRecord,
  WebhookEndpoint,
  WebhookReceipt,
  WebhookReceiptStatus,
} from './types';

export { SlidingWindowCounter, TokenBucket } from './rateLimit';
export { ValidatorCache } from './cache';
export { LOGGED_HEADERS, REDACTED_HEADERS, redactHeadersForLog } from './redaction';

export { ConnectorRegistry, descriptorOf } from './registry';
export type { CallOutcome } from './registry';

export {
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_REPLAY_WINDOW_MS,
  ReplayGuard,
  SIGNATURE_HEADERS,
  bodyByteLength,
  validateHost,
  verifyWebhookSignature,
} from './webhook';
export type { SignatureInput, SignatureResult, SignatureScheme } from './webhook';
