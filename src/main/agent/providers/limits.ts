/**
 * Provider request limits shared by every client and model listing.
 *
 * The OpenAI and Anthropic SDKs default to a 10-minute request timeout and two
 * hidden retries. Both are wrong for this app:
 *
 *  - A chat turn that hangs for ten minutes is indistinguishable from a dead
 *    provider; the person needs a bounded answer.
 *  - The turn loop already retries transient failures with a bounded backoff.
 *    A second retry layer inside the SDK multiplies the two (3 x 4 requests on
 *    a 504) and makes the number of attempts impossible to reason about.
 *
 * So the SDK is told to make exactly one attempt and wait at most
 * {@link PROVIDER_REQUEST_TIMEOUT_MS}; retry policy lives in `src/main/retry.ts`
 * and the turn loop, where it is bounded and observable.
 */
export const PROVIDER_REQUEST_TIMEOUT_MS = 120_000
export const PROVIDER_MAX_RETRIES = 0
export const MODEL_LIST_TIMEOUT_MS = 15_000

export function providerClientOptions(): { timeout: number; maxRetries: number } {
  return { timeout: PROVIDER_REQUEST_TIMEOUT_MS, maxRetries: PROVIDER_MAX_RETRIES }
}