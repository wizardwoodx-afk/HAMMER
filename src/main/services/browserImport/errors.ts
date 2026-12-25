/**
 * The typed failure every browser-profile import path raises. It lives in its
 * own module so the SQLite/crypto readers under `browserImport/` and the
 * orchestration in `browserImport.ts` share one class without a cycle;
 * `browserImport.ts` re-exports it, so existing importers keep working.
 */

/**
 * The stage that stopped a sign-in import. Stable codes, not prose: the
 * renderer maps each one to its own plain sentence, and no cookie name,
 * value or host ever travels with them.
 */
export type SignInFailureReason =
  | 'no-signins-file'
  | 'locked'
  | 'copy-failed'
  | 'sqlite-unavailable'
  | 'sqlite-open-failed'
  | 'query-failed'
  | 'key-unseal-failed'
  | 'app-bound'
  | 'zero-decryptable'

export class BrowserImportError extends Error {
  override readonly name = 'BrowserImportError'
  /** Which sign-in stage failed; null on the bookmark/history paths. */
  readonly reason: SignInFailureReason | null

  constructor(message: string, reason: SignInFailureReason | null = null) {
    super(message)
    this.reason = reason
  }
}
